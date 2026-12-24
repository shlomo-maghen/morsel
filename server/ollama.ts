import {
  buildArticleSystemPrompt,
  buildLessonUserPrompt,
  DEPTH_CONFIGS,
  extractCleanMorsels,
  type ProviderHealth,
  type StreamFollowUpOptions,
  type StreamMetrics,
  type StreamMorselsOptions,
} from './prompts.js';

export const OLLAMA_BASE_URL = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(
  /\/+$/,
  '',
);
const PREFERRED_MODELS = [
  process.env.MORSEL_MODEL,
  'gemma4:e2b',
  'llama3.2:3b',
  'gemma4:12b',
].filter(Boolean) as string[];

interface OllamaTagsResponse {
  models?: Array<{
    name?: string;
    model?: string;
  }>;
}

export async function checkOllamaHealth(): Promise<ProviderHealth> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);

  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, {
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        connected: false,
        provider: 'ollama',
        baseUrl: OLLAMA_BASE_URL,
        models: [],
        defaultModel: null,
        error: `Ollama returned status ${res.status}.`,
      };
    }

    const data = (await res.json()) as OllamaTagsResponse;
    const models = (data.models ?? [])
      .map((m) => m.name || m.model || '')
      .filter(Boolean);

    let defaultModel: string | null = null;
    for (const preferred of PREFERRED_MODELS) {
      const exact = models.find((m) => m === preferred);
      if (exact) {
        defaultModel = exact;
        break;
      }
      const prefix = models.find((m) => m.startsWith(preferred));
      if (prefix) {
        defaultModel = prefix;
        break;
      }
    }
    if (!defaultModel && models.length > 0) {
      defaultModel = models[0];
    }

    return {
      connected: true,
      provider: 'ollama',
      baseUrl: OLLAMA_BASE_URL,
      models,
      defaultModel,
    };
  } catch {
    return {
      connected: false,
      provider: 'ollama',
      baseUrl: OLLAMA_BASE_URL,
      models: [],
      defaultModel: null,
      error: `Could not reach Ollama at ${OLLAMA_BASE_URL}.`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

const modelMaxCtxCache = new Map<string, number>();

async function getModelMaxContext(model: string, signal?: AbortSignal): Promise<number | undefined> {
  const cached = modelMaxCtxCache.get(model);
  if (cached !== undefined) return cached;

  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      signal,
    });
    if (!res.ok) return undefined;

    const data = (await res.json()) as { model_info?: Record<string, unknown> };
    const info = data.model_info ?? {};
    for (const [key, val] of Object.entries(info)) {
      if (key.endsWith('.context_length') && typeof val === 'number' && val > 0) {
        modelMaxCtxCache.set(model, val);
        return val;
      }
    }
  } catch {
    // Ignore show failures; fall back to requested context size
  }
  return undefined;
}

const parsedMaxCtx = Number(process.env.MORSEL_MAX_CTX);
const MAX_NUM_CTX =
  Number.isFinite(parsedMaxCtx) && parsedMaxCtx >= 4096 ? Math.floor(parsedMaxCtx) : 16384;
const MAX_HISTORY_TURN_CHARS = 2000;
const SHARED_HEADROOM_TOKENS = 3072;
const OLLAMA_KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE || '15m';

function getFixedNumCtx(modelMaxCtx?: number): number {
  return modelMaxCtx ? Math.min(modelMaxCtx, MAX_NUM_CTX) : MAX_NUM_CTX;
}

const PRELOAD_COOLDOWN_MS = 5 * 60_000;
const inFlightPreloads = new Map<string, Promise<void>>();
const lastPreloadedAt = new Map<string, number>();

/**
 * Warms up an Ollama model in the background at the exact fixed `num_ctx` used by lessons
 * and follow-ups, so the first request skips cold model loading and KV cache allocation.
 */
export function preloadOllamaModel(model: string): Promise<void> {
  const existing = inFlightPreloads.get(model);
  if (existing) return existing;

  const lastAt = lastPreloadedAt.get(model) ?? 0;
  if (Date.now() - lastAt < PRELOAD_COOLDOWN_MS) {
    return Promise.resolve();
  }

  const task = (async () => {
    const start = performance.now();
    try {
      const modelMaxCtx = await getModelMaxContext(model);
      const numCtx = getFixedNumCtx(modelMaxCtx);

      const res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [],
          stream: false,
          keep_alive: OLLAMA_KEEP_ALIVE,
          options: {
            num_ctx: numCtx,
          },
        }),
      });

      if (!res.ok) return;

      const data = (await res.json().catch(() => null)) as { load_duration?: number } | null;
      lastPreloadedAt.set(model, Date.now());
      const elapsedMs = Math.round(performance.now() - start);
      const loadMs =
        typeof data?.load_duration === 'number' ? Math.round(data.load_duration / 1e6) : undefined;
      console.log(
        `[warmup] ollama ${model} (num_ctx=${numCtx}) ready in ${elapsedMs}ms${
          loadMs !== undefined ? ` (load=${loadMs}ms)` : ''
        }`,
      );
    } catch {
      // Best-effort warmup; ignore failures
    } finally {
      inFlightPreloads.delete(model);
    }
  })();

  inFlightPreloads.set(model, task);
  return task;
}

function capArticleContent(content: string, numCtx: number): string {
  const budgetTokens = Math.max(1500, numCtx - SHARED_HEADROOM_TOKENS);
  const maxChars = Math.floor(budgetTokens * 3.0);
  if (content.length <= maxChars) return content;
  return `${content.slice(0, maxChars).trimEnd()}\n\n[Article truncated to fit local model context window.]`;
}

interface OllamaChatChunk {
  message?: {
    content?: string;
    thinking?: string;
  };
  done?: boolean;
  error?: string;
  load_duration?: number;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
  eval_count?: number;
  eval_duration?: number;
}

export async function streamMorselsFromOllama(options: StreamMorselsOptions): Promise<number> {
  const { topic, articleTitle, articleContent, model, depth, signal, onMorsel, onMetrics } =
    options;
  const depthConfig = DEPTH_CONFIGS[depth];

  const modelMaxCtx = await getModelMaxContext(model, signal);
  const numCtx = getFixedNumCtx(modelMaxCtx);
  const boundedArticle = capArticleContent(articleContent, numCtx);

  const systemPrompt = buildArticleSystemPrompt(articleTitle, boundedArticle);
  const userPrompt = buildLessonUserPrompt(topic, articleTitle, depthConfig);
  const promptChars = systemPrompt.length + userPrompt.length;

  const basePayload = {
    model,
    stream: true,
    keep_alive: OLLAMA_KEEP_ALIVE,
    options: {
      temperature: 0.4,
      num_ctx: numCtx,
    },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };

  const llmStart = performance.now();
  const metrics: StreamMetrics = {
    promptChars,
    articleChars: boundedArticle.length,
    numCtx,
  };

  let res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...basePayload, think: false }),
    signal,
  });

  if (res.status === 400) {
    res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(basePayload),
      signal,
    });
  }

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Ollama returned status ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  let ndjsonBuffer = '';
  let textBuffer = '';
  let insideThinkTag = false;
  let emittedCount = 0;
  const seen = new Set<string>();
  const maxMorsels = depthConfig.hardCap;

  const emitLine = (line: string) => {
    if (emittedCount >= maxMorsels) return;
    const morsels = extractCleanMorsels(line);
    for (const morsel of morsels) {
      if (emittedCount >= maxMorsels) break;
      const key = morsel.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      onMorsel(morsel, emittedCount);
      emittedCount++;
    }
  };

  const processContentChunk = (chunkText: string) => {
    if (!chunkText) return;
    textBuffer += chunkText;

    while (true) {
      if (insideThinkTag) {
        const closeIdx = textBuffer.indexOf('</think>');
        if (closeIdx === -1) {
          textBuffer = textBuffer.slice(-8);
          return;
        }
        textBuffer = textBuffer.slice(closeIdx + '</think>'.length);
        insideThinkTag = false;
      } else {
        const openIdx = textBuffer.indexOf('<think>');
        if (openIdx === -1) break;
        const before = textBuffer.slice(0, openIdx);
        textBuffer = textBuffer.slice(openIdx + '<think>'.length);
        insideThinkTag = true;
        if (before) {
          for (const part of before.split('\n')) {
            emitLine(part);
          }
        }
      }
    }

    let newlineIdx = textBuffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = textBuffer.slice(0, newlineIdx);
      textBuffer = textBuffer.slice(newlineIdx + 1);
      emitLine(line);
      newlineIdx = textBuffer.indexOf('\n');
    }
  };

  const recordDoneStats = (parsed: OllamaChatChunk) => {
    if (typeof parsed.load_duration === 'number') {
      metrics.loadMs = Math.round(parsed.load_duration / 1e6);
    }
    if (typeof parsed.prompt_eval_duration === 'number') {
      metrics.promptEvalMs = Math.round(parsed.prompt_eval_duration / 1e6);
    }
    if (typeof parsed.prompt_eval_count === 'number') {
      metrics.promptTokens = parsed.prompt_eval_count;
    }
    if (typeof parsed.eval_duration === 'number') {
      metrics.evalMs = Math.round(parsed.eval_duration / 1e6);
    }
    if (typeof parsed.eval_count === 'number') {
      metrics.evalTokens = parsed.eval_count;
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      ndjsonBuffer += decoder.decode(value, { stream: true });
      let nl = ndjsonBuffer.indexOf('\n');
      while (nl !== -1) {
        const rawJson = ndjsonBuffer.slice(0, nl).trim();
        ndjsonBuffer = ndjsonBuffer.slice(nl + 1);
        if (rawJson) {
          const parsed = JSON.parse(rawJson) as OllamaChatChunk;
          if (parsed.error) {
            throw new Error(parsed.error);
          }
          if (parsed.message?.content) {
            if (metrics.ttftMs === undefined) {
              metrics.ttftMs = Math.round(performance.now() - llmStart);
            }
            processContentChunk(parsed.message.content);
          }
          if (parsed.done) {
            recordDoneStats(parsed);
          }
        }
        nl = ndjsonBuffer.indexOf('\n');
      }
    }

    if (ndjsonBuffer.trim()) {
      const parsed = JSON.parse(ndjsonBuffer.trim()) as OllamaChatChunk;
      if (parsed.message?.content) {
        if (metrics.ttftMs === undefined) {
          metrics.ttftMs = Math.round(performance.now() - llmStart);
        }
        processContentChunk(parsed.message.content);
      }
      if (parsed.done) {
        recordDoneStats(parsed);
      }
    }

    if (!insideThinkTag && textBuffer.trim()) {
      emitLine(textBuffer);
    }
  } finally {
    reader.releaseLock();
    onMetrics?.(metrics);
  }

  return emittedCount;
}

export async function streamFollowUpFromOllama(options: StreamFollowUpOptions): Promise<string> {
  const {
    articleTitle,
    articleContent,
    question,
    morselText,
    morselIndex,
    history = [],
    model,
    signal,
    onToken,
    onMetrics,
  } = options;

  const modelMaxCtx = await getModelMaxContext(model, signal);
  const numCtx = getFixedNumCtx(modelMaxCtx);
  const boundedArticle = capArticleContent(articleContent, numCtx);

  const systemPrompt = buildArticleSystemPrompt(articleTitle, boundedArticle);

  const recentHistory = history
    .filter(
      (t) =>
        (t.role === 'user' || t.role === 'assistant') &&
        typeof t.content === 'string' &&
        t.content.trim(),
    )
    .slice(-12)
    .map((t) => ({ role: t.role, content: t.content.trim().slice(0, MAX_HISTORY_TURN_CHARS) }));

  const morselContext = morselText
    ? morselIndex !== undefined
      ? `[Currently viewing morsel #${morselIndex + 1}: "${morselText}"]\n\n`
      : `[Focusing on this specific sentence from the discussion: "${morselText}"]\n\n`
    : '';
  const currentUserMessage = `${morselContext}Question: ${question}\n\nKeep your answer crisp, clear, and easy to digest (typically 2 to 4 short sentences, or a brief paragraph when more detail is asked for).`;

  const messages = [
    { role: 'system', content: systemPrompt },
    ...recentHistory,
    { role: 'user', content: currentUserMessage },
  ];

  const totalChars = messages.reduce((sum, m) => sum + m.content.length, 0);

  const basePayload = {
    model,
    stream: true,
    keep_alive: OLLAMA_KEEP_ALIVE,
    options: {
      temperature: 0.4,
      num_ctx: numCtx,
    },
    messages,
  };

  const llmStart = performance.now();
  const metrics: StreamMetrics = {
    promptChars: totalChars,
    articleChars: boundedArticle.length,
    numCtx,
  };

  let res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...basePayload, think: false }),
    signal,
  });

  if (res.status === 400) {
    res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(basePayload),
      signal,
    });
  }

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Ollama returned status ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  let ndjsonBuffer = '';
  let insideThinkTag = false;
  let pendingTagBuffer = '';
  let fullAnswer = '';

  const emitChunk = (chunk: string) => {
    if (!chunk) return;
    pendingTagBuffer += chunk;

    while (pendingTagBuffer.length > 0) {
      if (insideThinkTag) {
        const closeIdx = pendingTagBuffer.indexOf('</think>');
        if (closeIdx === -1) {
          pendingTagBuffer = pendingTagBuffer.slice(-8);
          return;
        }
        pendingTagBuffer = pendingTagBuffer.slice(closeIdx + '</think>'.length);
        insideThinkTag = false;
      } else {
        const openIdx = pendingTagBuffer.indexOf('<think>');
        if (openIdx !== -1) {
          const safe = pendingTagBuffer.slice(0, openIdx);
          if (safe) {
            fullAnswer += safe;
            onToken(safe);
          }
          pendingTagBuffer = pendingTagBuffer.slice(openIdx + '<think>'.length);
          insideThinkTag = true;
        } else {
          const possiblePartial = pendingTagBuffer.lastIndexOf('<');
          if (possiblePartial !== -1 && pendingTagBuffer.length - possiblePartial < 7) {
            const safe = pendingTagBuffer.slice(0, possiblePartial);
            if (safe) {
              fullAnswer += safe;
              onToken(safe);
            }
            pendingTagBuffer = pendingTagBuffer.slice(possiblePartial);
            return;
          }
          fullAnswer += pendingTagBuffer;
          onToken(pendingTagBuffer);
          pendingTagBuffer = '';
          return;
        }
      }
    }
  };

  const recordDoneStats = (parsed: OllamaChatChunk) => {
    if (typeof parsed.load_duration === 'number') {
      metrics.loadMs = Math.round(parsed.load_duration / 1e6);
    }
    if (typeof parsed.prompt_eval_duration === 'number') {
      metrics.promptEvalMs = Math.round(parsed.prompt_eval_duration / 1e6);
    }
    if (typeof parsed.prompt_eval_count === 'number') {
      metrics.promptTokens = parsed.prompt_eval_count;
    }
    if (typeof parsed.eval_duration === 'number') {
      metrics.evalMs = Math.round(parsed.eval_duration / 1e6);
    }
    if (typeof parsed.eval_count === 'number') {
      metrics.evalTokens = parsed.eval_count;
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      ndjsonBuffer += decoder.decode(value, { stream: true });
      let nl = ndjsonBuffer.indexOf('\n');
      while (nl !== -1) {
        const rawJson = ndjsonBuffer.slice(0, nl).trim();
        ndjsonBuffer = ndjsonBuffer.slice(nl + 1);
        if (rawJson) {
          const parsed = JSON.parse(rawJson) as OllamaChatChunk;
          if (parsed.error) throw new Error(parsed.error);
          if (parsed.message?.content) {
            if (metrics.ttftMs === undefined) {
              metrics.ttftMs = Math.round(performance.now() - llmStart);
            }
            emitChunk(parsed.message.content);
          }
          if (parsed.done) {
            recordDoneStats(parsed);
          }
        }
        nl = ndjsonBuffer.indexOf('\n');
      }
    }

    if (ndjsonBuffer.trim()) {
      const parsed = JSON.parse(ndjsonBuffer.trim()) as OllamaChatChunk;
      if (parsed.message?.content) {
        if (metrics.ttftMs === undefined) {
          metrics.ttftMs = Math.round(performance.now() - llmStart);
        }
        emitChunk(parsed.message.content);
      }
      if (parsed.done) {
        recordDoneStats(parsed);
      }
    }

    if (!insideThinkTag && pendingTagBuffer) {
      fullAnswer += pendingTagBuffer;
      onToken(pendingTagBuffer);
    }
  } finally {
    reader.releaseLock();
    onMetrics?.(metrics);
  }

  return fullAnswer.trim();
}
