export const OLLAMA_BASE_URL = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const PREFERRED_MODELS = [process.env.MORSEL_MODEL, 'gemma4:e2b', 'llama3.2:3b', 'gemma4:12b'].filter(
  Boolean,
) as string[];

export interface OllamaHealth {
  connected: boolean;
  baseUrl: string;
  models: string[];
  defaultModel: string | null;
}

interface OllamaTagsResponse {
  models?: Array<{
    name?: string;
    model?: string;
  }>;
}

export async function checkOllamaHealth(): Promise<OllamaHealth> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);

  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, {
      signal: controller.signal,
    });

    if (!res.ok) {
      return { connected: false, baseUrl: OLLAMA_BASE_URL, models: [], defaultModel: null };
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
      baseUrl: OLLAMA_BASE_URL,
      models,
      defaultModel,
    };
  } catch {
    return { connected: false, baseUrl: OLLAMA_BASE_URL, models: [], defaultModel: null };
  } finally {
    clearTimeout(timeout);
  }
}

export type LessonDepth = 'quick' | 'medium' | 'deep';

export interface DepthConfig {
  label: string;
  minMorsels: number;
  maxMorsels: number;
  hardCap: number;
  outputReserveTokens: number;
  guidance: string;
}

export const DEPTH_CONFIGS: Record<LessonDepth, DepthConfig> = {
  quick: {
    label: 'Quick',
    minMorsels: 6,
    maxMorsels: 8,
    hardCap: 10,
    outputReserveTokens: 768,
    guidance:
      'Give a crisp high-level overview across the whole article: focus only on what the topic is, why it matters, and the core mechanism or takeaway in plain language. Skip granular history and secondary details.',
  },
  medium: {
    label: 'Medium',
    minMorsels: 12,
    maxMorsels: 16,
    hardCap: 20,
    outputReserveTokens: 1280,
    guidance:
      'Give a balanced, well-rounded lesson: open with plain-language intuition, explain how it works and its core concepts, weave in key historical context and concrete examples, and finish with the big picture.',
  },
  deep: {
    label: 'Deep',
    minMorsels: 22,
    maxMorsels: 28,
    hardCap: 34,
    outputReserveTokens: 2048,
    guidance:
      'Give a thorough, rich deep dive: progress systematically from foundations into underlying mechanisms, terminology, historical turning points, notable variations or edge cases, limitations or debates, and broader impact—while keeping every individual sentence clear and self-contained.',
  },
};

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
  Number.isFinite(parsedMaxCtx) && parsedMaxCtx >= 4096 ? Math.floor(parsedMaxCtx) : 32768;
const MAX_HISTORY_TURN_CHARS = 2000;
// Fixed headroom shared across lesson depths and follow-ups so `boundedArticle` and `num_ctx`
// stay identical per article, letting Ollama (and cloud APIs) reuse the cached article prefix.
const SHARED_HEADROOM_TOKENS = 3072;

function computeNumCtx(totalChars: number, reserveTokens: number, modelMaxCtx?: number): number {
  // Conservative char-to-token ratio (~3.2 chars/token) so the article fits without silent truncation
  const estimatedInputTokens = Math.ceil(totalChars / 3.2);
  const needed = estimatedInputTokens + reserveTokens;
  const rounded = Math.max(4096, Math.ceil(needed / 2048) * 2048);
  const effectiveMax = modelMaxCtx ? Math.min(modelMaxCtx, MAX_NUM_CTX) : MAX_NUM_CTX;
  return Math.min(rounded, effectiveMax);
}

function capArticleContent(content: string, modelMaxCtx?: number): string {
  const effectiveMax = modelMaxCtx ? Math.min(modelMaxCtx, MAX_NUM_CTX) : MAX_NUM_CTX;
  const budgetTokens = Math.max(1500, effectiveMax - SHARED_HEADROOM_TOKENS);
  const maxChars = Math.floor(budgetTokens * 3.0);
  if (content.length <= maxChars) return content;
  return `${content.slice(0, maxChars).trimEnd()}\n\n[Article truncated to fit local model context window.]`;
}

export function parseLessonDepth(raw: unknown): LessonDepth {
  if (raw === 'quick' || raw === 'medium' || raw === 'deep') {
    return raw;
  }
  return 'medium';
}

function buildArticleSystemPrompt(articleTitle: string, boundedArticle: string): string {
  return `You are Morsel, an exceptionally clear, warm, and accurate teacher.
Base every response strictly on the Wikipedia article provided below. If the article does not contain enough information to answer a question, say so briefly and honestly rather than guessing.
Write in natural plain prose without heavy markdown formatting or filler openings like "Great question!".

Wikipedia article ("${articleTitle}"):
${boundedArticle}`;
}

function buildLessonUserPrompt(topic: string, articleTitle: string, config: DepthConfig): string {
  return `Task: Transform the Wikipedia article "${articleTitle}" into ${config.minMorsels} to ${config.maxMorsels} standalone teaching sentences ("morsels") arranged in a natural learning progression.
The learner asked: "${topic}"
Depth target (${config.label}): ${config.guidance}

Strict formatting rules:
- Output ONLY the sentences, with each sentence on its own line.
- Exactly ONE sentence per line, around 12 to 32 words, effortless to grasp in a single glance.
- Do NOT add numbering, bullet points, section headings, quotation marks around sentences, markdown bold/italics, or any introductory/closing remarks.
- Stay strictly faithful to the facts in the Wikipedia article.`;
}

const ABBREVIATIONS = new Set([
  'dr.',
  'mr.',
  'mrs.',
  'ms.',
  'prof.',
  'sr.',
  'jr.',
  'st.',
  'vs.',
  'etc.',
  'e.g.',
  'i.e.',
  'no.',
  'fig.',
  'vol.',
  'inc.',
  'ltd.',
  'co.',
  'ca.',
  'c.',
  'u.s.',
  'u.k.',
  'u.n.',
  'a.d.',
  'b.c.',
]);

const META_LINE_PATTERN =
  /^(here (are|is)|sure[,!.]|certainly[,!.]|below (are|is)|of course|let'?s explore|summary:|morsels?:|note:)/i;

function stripMarkdownAndPrefixes(raw: string): string {
  let line = raw
    .trim()
    .replace(/^\s*(?:\d+[\.\):\-]\s+|[-*•—–]+\s+)/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/(?<!\w)\*(.+?)\*(?!\w)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (
    (line.startsWith('"') && line.endsWith('"')) ||
    (line.startsWith('“') && line.endsWith('”'))
  ) {
    line = line.slice(1, -1).trim();
  }

  return line;
}

function splitMultiSentenceLine(line: string): string[] {
  const results: string[] = [];
  let start = 0;

  for (let i = 0; i < line.length - 2; i++) {
    const ch = line[i];
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;

    // Require whitespace followed by a capital letter or opening quote + capital
    const next = line[i + 1];
    if (next !== ' ') continue;

    let afterSpace = i + 2;
    while (afterSpace < line.length && (line[afterSpace] === ' ' || line[afterSpace] === '"' || line[afterSpace] === '“')) {
      afterSpace++;
    }
    const nextChar = line[afterSpace];
    if (!nextChar || nextChar < 'A' || nextChar > 'Z') continue;

    if (ch === '.') {
      const segment = line.slice(start, i + 1);
      const lastToken = segment.split(/\s+/).pop()?.toLowerCase() ?? '';
      if (ABBREVIATIONS.has(lastToken)) continue;
      // Single initial like "J." or "A."
      if (/^[a-z]\.$/.test(lastToken)) continue;
      // Decimal or multi-dot acronym like "U.S.A."
      if (/^([a-z]\.){2,}$/.test(lastToken)) continue;
    }

    const candidate = line.slice(start, i + 1).trim();
    if (candidate.length >= 20) {
      results.push(candidate);
      start = i + 2;
    }
  }

  const tail = line.slice(start).trim();
  if (tail) {
    results.push(tail);
  }

  return results.length > 0 ? results : [line];
}

export function extractCleanMorsels(rawLine: string): string[] {
  const cleaned = stripMarkdownAndPrefixes(rawLine);
  if (!cleaned || cleaned.length < 18) return [];
  if (cleaned.endsWith(':')) return [];
  if (META_LINE_PATTERN.test(cleaned)) return [];

  return splitMultiSentenceLine(cleaned)
    .map((s) => s.trim())
    .filter((s) => s.length >= 18 && !s.endsWith(':') && !META_LINE_PATTERN.test(s));
}

export interface StreamMorselsOptions {
  topic: string;
  articleTitle: string;
  articleContent: string;
  model: string;
  depth: LessonDepth;
  signal?: AbortSignal;
  onMorsel: (text: string, index: number) => void;
}

interface OllamaChatChunk {
  message?: {
    content?: string;
    thinking?: string;
  };
  done?: boolean;
  error?: string;
}

export async function streamMorselsFromOllama(options: StreamMorselsOptions): Promise<number> {
  const { topic, articleTitle, articleContent, model, depth, signal, onMorsel } = options;
  const depthConfig = DEPTH_CONFIGS[depth];

  const modelMaxCtx = await getModelMaxContext(model, signal);
  const boundedArticle = capArticleContent(articleContent, modelMaxCtx);

  const systemPrompt = buildArticleSystemPrompt(articleTitle, boundedArticle);
  const userPrompt = buildLessonUserPrompt(topic, articleTitle, depthConfig);

  const baseArticleNumCtx = computeNumCtx(systemPrompt.length, SHARED_HEADROOM_TOKENS, modelMaxCtx);
  const numCtx = Math.max(
    baseArticleNumCtx,
    computeNumCtx(systemPrompt.length + userPrompt.length, depthConfig.outputReserveTokens, modelMaxCtx),
  );

  const basePayload = {
    model,
    stream: true,
    options: {
      temperature: 0.4,
      num_ctx: numCtx,
    },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };

  let res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...basePayload, think: false }),
    signal,
  });

  // Fallback for older Ollama versions that do not support the `think` flag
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

    // Handle any inline <think>...</think> tags gracefully
    while (true) {
      if (insideThinkTag) {
        const closeIdx = textBuffer.indexOf('</think>');
        if (closeIdx === -1) {
          textBuffer = '';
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
          const parts = before.split('\n');
          for (const part of parts) {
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
            processContentChunk(parsed.message.content);
          }
        }
        nl = ndjsonBuffer.indexOf('\n');
      }
    }

    if (ndjsonBuffer.trim()) {
      const parsed = JSON.parse(ndjsonBuffer.trim()) as OllamaChatChunk;
      if (parsed.message?.content) {
        processContentChunk(parsed.message.content);
      }
    }

    if (!insideThinkTag && textBuffer.trim()) {
      emitLine(textBuffer);
    }
  } finally {
    reader.releaseLock();
  }

  return emittedCount;
}

export interface FollowUpTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface StreamFollowUpOptions {
  articleTitle: string;
  articleContent: string;
  question: string;
  morselText?: string;
  morselIndex?: number;
  history?: FollowUpTurn[];
  model: string;
  signal?: AbortSignal;
  onToken: (token: string) => void;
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
  } = options;

  const modelMaxCtx = await getModelMaxContext(model, signal);
  const boundedArticle = capArticleContent(articleContent, modelMaxCtx);

  const systemPrompt = buildArticleSystemPrompt(articleTitle, boundedArticle);

  const recentHistory = history
    .filter((t) => (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string' && t.content.trim())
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

  const baseArticleNumCtx = computeNumCtx(systemPrompt.length, SHARED_HEADROOM_TOKENS, modelMaxCtx);
  const totalChars = messages.reduce((sum, m) => sum + m.content.length, 0);
  const numCtx = Math.max(baseArticleNumCtx, computeNumCtx(totalChars, 1024, modelMaxCtx));

  const basePayload = {
    model,
    stream: true,
    options: {
      temperature: 0.4,
      num_ctx: numCtx,
    },
    messages,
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
          // Keep tail in case closing tag splits across chunks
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
          // Hold back up to 6 trailing chars only if they could be the start of "<think>"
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
            emitChunk(parsed.message.content);
          }
        }
        nl = ndjsonBuffer.indexOf('\n');
      }
    }

    if (ndjsonBuffer.trim()) {
      const parsed = JSON.parse(ndjsonBuffer.trim()) as OllamaChatChunk;
      if (parsed.message?.content) {
        emitChunk(parsed.message.content);
      }
    }

    if (!insideThinkTag && pendingTagBuffer) {
      fullAnswer += pendingTagBuffer;
      onToken(pendingTagBuffer);
    }
  } finally {
    reader.releaseLock();
  }

  return fullAnswer.trim();
}
