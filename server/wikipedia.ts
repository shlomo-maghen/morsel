const WIKIPEDIA_API = 'https://en.wikipedia.org/w/api.php';

function getWikipediaUserAgent(): string {
  const siteUrl =
    process.env.OPENROUTER_SITE_URL?.trim() ||
    (process.env.RAILWAY_PUBLIC_DOMAIN?.trim()
      ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN.trim()}`
      : 'https://github.com/morsel-app/morsel');
  return `MorselLearningApp/1.0 (${siteUrl}) node-fetch`;
}

export interface ArticleAlternative {
  pageid: number;
  title: string;
  description: string;
}

export interface WikipediaArticle {
  pageid: number;
  title: string;
  url: string;
  description: string;
  extract: string;
  alternatives: ArticleAlternative[];
}

export class WikipediaNotFoundError extends Error {
  constructor(query: string) {
    super(`No Wikipedia article found for "${query}".`);
    this.name = 'WikipediaNotFoundError';
  }
}

interface PageMeta {
  pageid: number;
  title: string;
  index?: number;
  fullurl?: string;
  description?: string;
  extract?: string;
  pageprops?: {
    disambiguation?: string;
  };
  missing?: boolean;
}

/**
 * Strips conversational question framing (e.g. "How photosynthesis works" -> "photosynthesis")
 * so Wikipedia matches canonical encyclopedia titles instead of random articles containing "how ... works".
 */
export function normalizeLearningQuery(raw: string): string {
  let q = raw.trim().replace(/[?!.]+$/g, '').trim();

  const prefixPatterns = [
    /^(?:can you |could you |please )?(?:explain|teach me|tell me|i want to learn|help me understand)(?:\s+about|\s+how|\s+what|\s+why)?\s+/i,
    /^(?:how\s+(?:does|do|did|can|to)|what\s+(?:is|are|was|were)|why\s+(?:is|are|do|does|did)|who\s+(?:is|are|was|were))\s+/i,
    /^(?:how)\s+/i,
    /^(?:the\s+basics\s+of|basics\s+of|introduction\s+to|overview\s+of)\s+/i,
  ];

  for (let pass = 0; pass < 2; pass++) {
    for (const pattern of prefixPatterns) {
      q = q.replace(pattern, '').trim();
    }
  }

  q = q.replace(/\s+(?:work|works|worked|working|explained|basics|overview|mean|means)$/i, '').trim();
  q = q.replace(/^(?:the|a|an)\s+/i, '').trim();

  return q.length >= 2 ? q : raw.trim();
}

async function wikiFetch(params: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const url = new URL(WIKIPEDIA_API);
  url.searchParams.set('format', 'json');
  url.searchParams.set('formatversion', '2');
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  const userAgent = getWikipediaUserAgent();

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, {
      headers: {
        'User-Agent': userAgent,
        'Api-User-Agent': userAgent,
        Accept: 'application/json',
      },
      signal,
    });

    if (res.status === 429 && attempt === 0) {
      const retryAfter = Number(res.headers.get('retry-after') || '1');
      await new Promise((r) => setTimeout(r, Math.min(retryAfter, 3) * 1000));
      continue;
    }

    if (!res.ok) {
      throw new Error(`Wikipedia API returned ${res.status}`);
    }

    return (await res.json()) as Record<string, unknown>;
  }

  throw new Error('Wikipedia API rate limit exceeded. Please try again in a moment.');
}

const STOP_HEADINGS =
  /^(see also|references|external links|further reading|notes|citations|sources|bibliography|footnotes|works cited|notes and references)$/i;

export function cleanArticleExtract(raw: string): string {
  const lines = raw.split(/\r?\n/);
  const kept: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (STOP_HEADINGS.test(trimmed)) {
      break;
    }
    kept.push(line);
  }

  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const MAX_CACHED_ARTICLES = 25;
const articleCache = new Map<number, WikipediaArticle>();

function cacheArticle(article: WikipediaArticle): void {
  // Refresh insertion order for simple LRU eviction
  articleCache.delete(article.pageid);
  articleCache.set(article.pageid, article);
  if (articleCache.size > MAX_CACHED_ARTICLES) {
    const oldestKey = articleCache.keys().next().value;
    if (oldestKey !== undefined) {
      articleCache.delete(oldestKey);
    }
  }
}

export function getCachedArticle(pageId: number): WikipediaArticle | undefined {
  const existing = articleCache.get(pageId);
  if (existing) {
    // Bump recency
    articleCache.delete(pageId);
    articleCache.set(pageId, existing);
  }
  return existing;
}

export async function getCachedOrFetchArticle(
  pageId: number,
  signal?: AbortSignal,
): Promise<WikipediaArticle> {
  const cached = getCachedArticle(pageId);
  if (cached) return cached;
  return findAndFetchWikipediaArticle('', pageId, signal);
}

export async function findAndFetchWikipediaArticle(
  topic: string,
  explicitPageId?: number,
  signal?: AbortSignal,
): Promise<WikipediaArticle> {
  const trimmedTopic = topic.trim();
  if (!trimmedTopic && !explicitPageId) {
    throw new WikipediaNotFoundError('');
  }

  // Fast path: reuse cached article when reloading the exact same page (e.g., depth/model switch)
  if (explicitPageId) {
    const cached = getCachedArticle(explicitPageId);
    if (cached) {
      return cached;
    }
  }

  let alternatives: ArticleAlternative[] = [];
  let chosenPageId = explicitPageId;

  if (trimmedTopic) {
    const normalized = normalizeLearningQuery(trimmedTopic);

    const searchWithGenerator = async (q: string): Promise<PageMeta[]> => {
      const data = await wikiFetch(
        {
          action: 'query',
          generator: 'search',
          gsrsearch: q,
          gsrlimit: '6',
          prop: 'pageprops|description',
          ppprop: 'disambiguation',
        },
        signal,
      );
      const pages = ((data.query as { pages?: PageMeta[] } | undefined)?.pages ?? []).filter(
        (p) => typeof p.pageid === 'number' && !p.missing,
      );
      return pages.sort((a, b) => (a.index ?? 999) - (b.index ?? 999));
    };

    let pages = await searchWithGenerator(normalized);
    if (pages.length === 0 && normalized.toLowerCase() !== trimmedTopic.toLowerCase()) {
      pages = await searchWithGenerator(trimmedTopic);
    }

    if (pages.length === 0 && !chosenPageId) {
      throw new WikipediaNotFoundError(trimmedTopic);
    }

    if (pages.length > 0) {
      const nonDisambig = pages.filter((p) => p.pageprops?.disambiguation === undefined);
      const pool = nonDisambig.length > 0 ? nonDisambig : pages;

      // Prefer an exact title match (case-insensitive) if present in the top results
      const exactIdx = pool.findIndex(
        (p) =>
          p.title.toLowerCase() === normalized.toLowerCase() ||
          p.title.toLowerCase() === trimmedTopic.toLowerCase(),
      );
      if (exactIdx > 0) {
        const [exact] = pool.splice(exactIdx, 1);
        pool.unshift(exact);
      }

      if (!chosenPageId) {
        chosenPageId = pool[0].pageid;
      }

      alternatives = pool
        .filter((c) => c.pageid !== chosenPageId)
        .slice(0, 3)
        .map((c) => ({
          pageid: c.pageid,
          title: c.title,
          description: c.description ?? '',
        }));
    }
  }

  if (!chosenPageId) {
    throw new WikipediaNotFoundError(trimmedTopic);
  }

  const extractData = await wikiFetch(
    {
      action: 'query',
      pageids: String(chosenPageId),
      prop: 'extracts|info|description',
      explaintext: '1',
      exsectionformat: 'plain',
      inprop: 'url',
      redirects: '1',
    },
    signal,
  );

  const pages = (extractData.query as { pages?: PageMeta[] } | undefined)?.pages ?? [];
  const page = pages[0];

  if (!page || page.missing || !page.extract?.trim()) {
    throw new WikipediaNotFoundError(trimmedTopic || String(chosenPageId));
  }

  const extract = cleanArticleExtract(page.extract);
  if (!extract) {
    throw new WikipediaNotFoundError(page.title);
  }

  const fallbackUrl = `https://en.wikipedia.org/?curid=${page.pageid}`;
  const safeUrl =
    typeof page.fullurl === 'string' && page.fullurl.startsWith('https://')
      ? page.fullurl
      : fallbackUrl;

  const article: WikipediaArticle = {
    pageid: page.pageid,
    title: page.title,
    url: safeUrl,
    description: page.description ?? '',
    extract,
    alternatives,
  };

  cacheArticle(article);
  return article;
}

export async function fetchRelatedWikipediaArticles(
  title: string,
  excludePageId: number,
  signal?: AbortSignal,
): Promise<ArticleAlternative[]> {
  try {
    const data = await wikiFetch(
      {
        action: 'query',
        generator: 'search',
        gsrsearch: `morelike:${title}`,
        gsrlimit: '8',
        prop: 'pageprops|description',
        ppprop: 'disambiguation',
      },
      signal,
    );

    const pages = ((data.query as { pages?: PageMeta[] } | undefined)?.pages ?? [])
      .filter(
        (p) =>
          typeof p.pageid === 'number' &&
          !p.missing &&
          p.pageid !== excludePageId &&
          p.pageprops?.disambiguation === undefined &&
          !/^list of /i.test(p.title),
      )
      .sort((a, b) => (a.index ?? 999) - (b.index ?? 999));

    // Prefer pages that have a concise description, while preserving relevance order
    const withDesc = pages.filter((p) => Boolean(p.description));
    const withoutDesc = pages.filter((p) => !p.description);
    const ordered = [...withDesc, ...withoutDesc];

    return ordered.slice(0, 4).map((p) => ({
      pageid: p.pageid,
      title: p.title,
      description: p.description ?? '',
    }));
  } catch {
    return [];
  }
}
