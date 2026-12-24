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

const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

const DEFAULT_OPENROUTER_MODELS = [
  'google/gemini-2.5-flash',
  'google/gemini-2.5-flash-lite',
  'openai/gpt-4o-mini',
  'anthropic/claude-haiku-4.5',
  'meta-llama/llama-3.3-70b-instruct',
];

function getOpenRouterBaseUrl(): string {
  return (process.env.OPENROUTER_BASE_URL || DEFAULT_OPENROUTER_BASE_URL).replace(/\/+$/, '');
}

function getServerOpenRouterApiKey(): string {
  return (process.env.OPENROUTER_API_KEY || '').trim();
}

export function resolveOpenRouterApiKey(userApiKey?: string): {
  apiKey: string;
  isUserKey: boolean;
} {
  const cleanedUserKey = (userApiKey || '').trim();
  if (cleanedUserKey) {
    return { apiKey: cleanedUserKey, isUserKey: true };
  }
  return { apiKey: getServerOpenRouterApiKey(), isUserKey: false };
}

function getOpenRouterSiteUrl(): string {
  if (process.env.OPENROUTER_SITE_URL?.trim()) {
    return process.env.OPENROUTER_SITE_URL.trim();
  }
  if (process.env.RAILWAY_PUBLIC_DOMAIN?.trim()) {
    return `https://${process.env.RAILWAY_PUBLIC_DOMAIN.trim()}`;
  }
  return 'http://localhost:3001';
}

function getOpenRouterAppName(): string {
  return (process.env.OPENROUTER_APP_NAME || 'Morsel').trim();
}

export function getConfiguredOpenRouterModels(): { models: string[]; defaultModel: string } {
  const configuredDefault = (process.env.OPENROUTER_MODEL || '').trim();
  const configuredList = (process.env.OPENROUTER_MODELS || '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

  const models = configuredList.length > 0 ? [...configuredList] : [...DEFAULT_OPENROUTER_MODELS];

  if (configuredDefault) {
    const existingIdx = models.indexOf(configuredDefault);
    if (existingIdx > 0) {
      models.splice(existingIdx, 1);
      models.unshift(configuredDefault);
    } else if (existingIdx === -1) {
      models.unshift(configuredDefault);
    }
  }

  const uniqueModels = Array.from(new Set(models));
  const defaultModel = configuredDefault || uniqueModels[0];
  return { models: uniqueModels, defaultModel };
}

function getOpenRouterHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': getOpenRouterSiteUrl(),
    'X-Title': getOpenRouterAppName(),
  };
}

export async function checkOpenRouterHealth(userApiKey?: string): Promise<ProviderHealth> {
  const { apiKey, isUserKey } = resolveOpenRouterApiKey(userApiKey);
  const { models, defaultModel } = getConfiguredOpenRouterModels();
  const hasServerKey = Boolean(getServerOpenRouterApiKey());

  if (!apiKey) {
    return {
      connected: false,
      provider: 'openrouter',
      models,
      defaultModel,
      hasServerKey,
      error: 'Enter your OpenRouter API key to connect.',
    };
  }

  const baseUrl = getOpenRouterBaseUrl();
  const isOfficialOpenRouter = /^https:\/\/openrouter\.ai(\/|$)/i.test(baseUrl);

  if (!isOfficialOpenRouter) {
    return {
      connected: true,
      provider: 'openrouter',
      models,
      defaultModel,
      hasServerKey: !isUserKey && hasServerKey,
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);

  try {
    const res = await fetch(`${baseUrl}/key`, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
    });

    if (res.status === 401 || res.status === 403) {
      return {
        connected: false,
        provider: 'openrouter',
        models,
        defaultModel,
        hasServerKey,
        error: 'OpenRouter rejected that API key. Double-check it and try again.',
      };
    }

    if (!res.ok) {
      return {
        connected: false,
        provider: 'openrouter',
        models,
        defaultModel,
        hasServerKey,
        error: `OpenRouter returned status ${res.status}.`,
      };
    }

    return {
      connected: true,
      provider: 'openrouter',
      models,
      defaultModel,
      hasServerKey: !isUserKey && hasServerKey,
    };
  } catch {
    return {
      connected: false,
      provider: 'openrouter',
      models,
      defaultModel,
      hasServerKey,
      error: 'Could not reach OpenRouter right now. Please try again.',
    };
  } finally {
    clearTimeout(timeout);
  }
}

function getMaxContextTokens(): number {
  const parsed = Number(process.env.MORSEL_MAX_CTX);
  return Number.isFinite(parsed) && parsed >= 4096 ? Math.floor(parsed) : 65536;
}

const MAX_HISTORY_TURN_CHARS = 2000;
const SHARED_HEADROOM_TOKENS = 4096;

function capArticleContent(content: string): string {
  const budgetTokens = Math.max(2000, getMaxContextTokens() - SHARED_HEADROOM_TOKENS);
  const maxChars = Math.floor(budgetTokens * 3.2);
  if (content.length <= maxChars) return content;
  return `${content.slice(0, maxChars).trimEnd()}\n\n[Article truncated to fit context limit.]`;
}

interface OpenRouterErrorObject {
  message?: string;
  code?: number | string;
  metadata?: {
    raw?: unknown;
    provider_name?: string;
  };
}

interface OpenRouterErrorPayload {
  error?: OpenRouterErrorObject;
}

interface OpenRouterStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
    };
    finish_reason?: string | null;
  }>;
  error?: OpenRouterErrorObject;
}

function extractRawErrorDetail(raw: unknown): string | undefined {
  if (!raw) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { message?: string } | string;
        message?: string;
        detail?: string;
      };
      if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim();
      if (typeof parsed.error === 'object' && parsed.error?.message) return parsed.error.message;
      if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
      if (typeof parsed.detail === 'string' && parsed.detail.trim()) return parsed.detail.trim();
    } catch {
      // Plain text error
    }
    return trimmed.slice(0, 300);
  }
  if (typeof raw === 'object') {
    const obj = raw as { error?: { message?: string }; message?: string };
    if (obj.error?.message) return obj.error.message;
    if (obj.message) return obj.message;
  }
  return undefined;
}

function formatOpenRouterError(
  error: OpenRouterErrorObject,
  model?: string,
  status?: number,
): string {
  console.error('[OpenRouter error]', { model, status, error });

  const baseMessage =
    error.message?.trim() ||
    (status ? `OpenRouter returned status ${status}.` : 'OpenRouter request failed.');
  const providerName = error.metadata?.provider_name?.trim();
  const detail = extractRawErrorDetail(error.metadata?.raw);

  if (detail && detail !== baseMessage) {
    return providerName
      ? `${baseMessage} (${providerName}): ${detail}`
      : `${baseMessage}: ${detail}`;
  }
  if (providerName) {
    return `${baseMessage} (${providerName}).`;
  }
  return baseMessage;
}

async function parseOpenRouterError(res: Response, model: string): Promise<string> {
  const raw = await res.text().catch(() => '');
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as OpenRouterErrorPayload;
      if (parsed.error) {
        return formatOpenRouterError(parsed.error, model, res.status);
      }
    } catch {
      // Not JSON
    }
    console.error('[OpenRouter error]', { model, status: res.status, raw: raw.slice(0, 500) });
    if (raw.length < 300) return raw;
  }
  return `OpenRouter returned status ${res.status}.`;
}

async function readOpenRouterSSEStream(
  res: Response,
  model: string,
  onContentDelta: (delta: string) => void,
): Promise<void> {
  if (!res.body) {
    throw new Error('OpenRouter returned an empty response body.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';

  const processLine = (rawLine: string): boolean => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) return false;
    if (!line.startsWith('data:')) return false;

    const payload = line.slice('data:'.length).trim();
    if (!payload) return false;
    if (payload === '[DONE]') return true;

    let parsed: OpenRouterStreamChunk;
    try {
      parsed = JSON.parse(payload) as OpenRouterStreamChunk;
    } catch {
      return false;
    }

    if (parsed.error) {
      throw new Error(formatOpenRouterError(parsed.error, model));
    }

    const delta = parsed.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta.length > 0) {
      onContentDelta(delta);
    }

    return false;
  };

  try {
    let doneFlag = false;
    while (!doneFlag) {
      const { value, done } = await reader.read();
      if (done) break;

      sseBuffer += decoder.decode(value, { stream: true });
      let nl = sseBuffer.indexOf('\n');
      while (nl !== -1) {
        const line = sseBuffer.slice(0, nl);
        sseBuffer = sseBuffer.slice(nl + 1);
        if (processLine(line)) {
          doneFlag = true;
          break;
        }
        nl = sseBuffer.indexOf('\n');
      }
    }

    if (!doneFlag && sseBuffer.trim()) {
      processLine(sseBuffer);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function streamMorselsFromOpenRouter(options: StreamMorselsOptions): Promise<number> {
  const {
    topic,
    articleTitle,
    articleContent,
    model,
    depth,
    apiKey: rawApiKey,
    signal,
    onMorsel,
    onMetrics,
  } = options;
  const { apiKey } = resolveOpenRouterApiKey(rawApiKey);
  if (!apiKey) {
    throw new Error('OpenRouter API key is required.');
  }

  const depthConfig = DEPTH_CONFIGS[depth];
  const boundedArticle = capArticleContent(articleContent);
  const systemPrompt = buildArticleSystemPrompt(articleTitle, boundedArticle);
  const userPrompt = buildLessonUserPrompt(topic, articleTitle, depthConfig);

  const llmStart = performance.now();
  const metrics: StreamMetrics = {
    promptChars: systemPrompt.length + userPrompt.length,
    articleChars: boundedArticle.length,
  };

  const res = await fetch(`${getOpenRouterBaseUrl()}/chat/completions`, {
    method: 'POST',
    headers: getOpenRouterHeaders(apiKey),
    body: JSON.stringify({
      model,
      stream: true,
      temperature: 0.4,
      max_tokens: depthConfig.outputReserveTokens,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
    signal,
  });

  if (!res.ok) {
    throw new Error(await parseOpenRouterError(res, model));
  }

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
    if (metrics.ttftMs === undefined) {
      metrics.ttftMs = Math.round(performance.now() - llmStart);
    }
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

  try {
    await readOpenRouterSSEStream(res, model, processContentChunk);

    if (!insideThinkTag && textBuffer.trim()) {
      emitLine(textBuffer);
    }
  } finally {
    onMetrics?.(metrics);
  }

  return emittedCount;
}

export async function streamFollowUpFromOpenRouter(options: StreamFollowUpOptions): Promise<string> {
  const {
    articleTitle,
    articleContent,
    question,
    morselText,
    morselIndex,
    history = [],
    model,
    apiKey: rawApiKey,
    signal,
    onToken,
    onMetrics,
  } = options;

  const { apiKey } = resolveOpenRouterApiKey(rawApiKey);
  if (!apiKey) {
    throw new Error('OpenRouter API key is required.');
  }

  const boundedArticle = capArticleContent(articleContent);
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

  const llmStart = performance.now();
  const metrics: StreamMetrics = {
    promptChars: messages.reduce((sum, m) => sum + m.content.length, 0),
    articleChars: boundedArticle.length,
  };

  const res = await fetch(`${getOpenRouterBaseUrl()}/chat/completions`, {
    method: 'POST',
    headers: getOpenRouterHeaders(apiKey),
    body: JSON.stringify({
      model,
      stream: true,
      temperature: 0.4,
      max_tokens: 1024,
      messages,
    }),
    signal,
  });

  if (!res.ok) {
    throw new Error(await parseOpenRouterError(res, model));
  }

  let insideThinkTag = false;
  let pendingTagBuffer = '';
  let fullAnswer = '';

  const emitChunk = (chunk: string) => {
    if (!chunk) return;
    if (metrics.ttftMs === undefined) {
      metrics.ttftMs = Math.round(performance.now() - llmStart);
    }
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

  try {
    await readOpenRouterSSEStream(res, model, emitChunk);

    if (!insideThinkTag && pendingTagBuffer) {
      fullAnswer += pendingTagBuffer;
      onToken(pendingTagBuffer);
    }
  } finally {
    onMetrics?.(metrics);
  }

  return fullAnswer.trim();
}
