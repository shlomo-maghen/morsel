export type AIProvider = 'ollama' | 'openrouter';

export interface ProviderHealth {
  connected: boolean;
  provider: AIProvider;
  baseUrl?: string;
  models: string[];
  defaultModel: string | null;
  hasServerKey?: boolean;
  error?: string;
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
    outputReserveTokens: 1024,
    guidance:
      'Give a crisp high-level overview across the whole article: focus only on what the topic is, why it matters, and the core mechanism or takeaway in plain language. Skip granular history and secondary details.',
  },
  medium: {
    label: 'Medium',
    minMorsels: 12,
    maxMorsels: 16,
    hardCap: 20,
    outputReserveTokens: 2048,
    guidance:
      'Give a balanced, well-rounded lesson: open with plain-language intuition, explain how it works and its core concepts, weave in key historical context and concrete examples, and finish with the big picture.',
  },
  deep: {
    label: 'Deep',
    minMorsels: 22,
    maxMorsels: 28,
    hardCap: 34,
    outputReserveTokens: 4096,
    guidance:
      'Give a thorough, rich deep dive: progress systematically from foundations into underlying mechanisms, terminology, historical turning points, notable variations or edge cases, limitations or debates, and broader impact—while keeping every individual sentence clear and self-contained.',
  },
};

export function parseLessonDepth(raw: unknown): LessonDepth {
  if (raw === 'quick' || raw === 'medium' || raw === 'deep') {
    return raw;
  }
  return 'medium';
}

export function parseProvider(raw: unknown): AIProvider {
  if (raw === 'openrouter') return 'openrouter';
  return 'ollama';
}

export function buildArticleSystemPrompt(articleTitle: string, boundedArticle: string): string {
  return `You are Morsel, an exceptionally clear, warm, and accurate teacher.
Base every response strictly on the Wikipedia article provided below. If the article does not contain enough information to answer a question, say so briefly and honestly rather than guessing.
Write in natural plain prose without heavy markdown formatting or filler openings like "Great question!".

Wikipedia article ("${articleTitle}"):
${boundedArticle}`;
}

export function buildLessonUserPrompt(
  topic: string,
  articleTitle: string,
  config: DepthConfig,
): string {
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

    const next = line[i + 1];
    if (next !== ' ') continue;

    let afterSpace = i + 2;
    while (
      afterSpace < line.length &&
      (line[afterSpace] === ' ' || line[afterSpace] === '"' || line[afterSpace] === '“')
    ) {
      afterSpace++;
    }
    const nextChar = line[afterSpace];
    if (!nextChar || nextChar < 'A' || nextChar > 'Z') continue;

    if (ch === '.') {
      const segment = line.slice(start, i + 1);
      const lastToken = segment.split(/\s+/).pop()?.toLowerCase() ?? '';
      if (ABBREVIATIONS.has(lastToken)) continue;
      if (/^[a-z]\.$/.test(lastToken)) continue;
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

export interface StreamMetrics {
  promptChars: number;
  articleChars: number;
  numCtx?: number;
  ttftMs?: number;
  loadMs?: number;
  promptEvalMs?: number;
  promptTokens?: number;
  evalMs?: number;
  evalTokens?: number;
}

export interface StreamMorselsOptions {
  topic: string;
  articleTitle: string;
  articleContent: string;
  model: string;
  depth: LessonDepth;
  apiKey?: string;
  signal?: AbortSignal;
  onMorsel: (text: string, index: number) => void;
  onMetrics?: (metrics: StreamMetrics) => void;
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
  apiKey?: string;
  signal?: AbortSignal;
  onToken: (token: string) => void;
  onMetrics?: (metrics: StreamMetrics) => void;
}
