import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkOllamaHealth,
  preloadOllamaModel,
  streamFollowUpFromOllama,
  streamMorselsFromOllama,
} from './ollama.js';
import {
  checkOpenRouterHealth,
  getConfiguredOpenRouterModels,
  resolveOpenRouterApiKey,
  streamFollowUpFromOpenRouter,
  streamMorselsFromOpenRouter,
} from './openrouter.js';
import {
  type AIProvider,
  DEPTH_CONFIGS,
  type FollowUpTurn,
  type LessonDepth,
  parseLessonDepth,
  parseProvider,
  type StreamMetrics,
} from './prompts.js';
import {
  fetchRelatedWikipediaArticles,
  findAndFetchWikipediaArticle,
  getCachedOrFetchArticle,
  WikipediaNotFoundError,
} from './wikipedia.js';

function parseHostArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--host') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        return next.trim() || '0.0.0.0';
      }
      return '0.0.0.0';
    }
    if (arg.startsWith('--host=')) {
      return arg.slice('--host='.length).trim() || '0.0.0.0';
    }
  }
  return undefined;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const isHostedEnv = Boolean(
  process.env.RAILWAY_ENVIRONMENT ||
    process.env.RAILWAY_PUBLIC_DOMAIN ||
    process.env.NODE_ENV === 'production' ||
    process.env.PORT,
);
const HOST =
  parseHostArg(process.argv.slice(2)) ||
  process.env.HOST ||
  (isHostedEnv ? '0.0.0.0' : 'localhost');
const PORT = Number(process.env.PORT || 3001);
const IS_LOOPBACK_HOST = HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1';

const MAX_TOPIC_LENGTH = 200;
const MAX_QUESTION_LENGTH = 1000;
const MAX_MORSEL_TEXT_LENGTH = 600;
const MAX_MODEL_LENGTH = 120;
const MAX_API_KEY_LENGTH = 300;
const parsedMaxStreams = Number(process.env.MORSEL_MAX_CONCURRENT_STREAMS);
const MAX_CONCURRENT_STREAMS =
  Number.isFinite(parsedMaxStreams) && parsedMaxStreams >= 1 ? Math.floor(parsedMaxStreams) : 20;
let activeStreams = 0;

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1';
}

function getHostnameFromHostHeader(hostHeader: string): string {
  if (hostHeader.startsWith('[')) {
    const end = hostHeader.indexOf(']');
    return end !== -1 ? hostHeader.slice(0, end + 1) : hostHeader;
  }
  const colonIdx = hostHeader.indexOf(':');
  return colonIdx !== -1 ? hostHeader.slice(0, colonIdx) : hostHeader;
}

function sanitizeApiKey(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_API_KEY_LENGTH) return undefined;
  return trimmed;
}

function sanitizeModel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, MAX_MODEL_LENGTH);
}

app.use(express.json({ limit: '64kb' }));

// Lightweight liveness endpoint for Railway health checks
app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true });
});

// Protect API endpoints from cross-site drive-by requests (and DNS rebinding when bound locally)
app.use('/api', (req, res, next) => {
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite === 'cross-site') {
    res.status(403).json({ error: 'Cross-site requests are not allowed.' });
    return;
  }

  if (IS_LOOPBACK_HOST) {
    const hostHeader = req.headers.host;
    if (hostHeader && !isLocalHostname(getHostnameFromHostHeader(hostHeader))) {
      res.status(403).json({ error: 'Forbidden host.' });
      return;
    }

    const originHeader = req.headers.origin;
    if (originHeader) {
      try {
        const parsedOrigin = new URL(originHeader);
        if (!isLocalHostname(parsedOrigin.hostname)) {
          res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
          return;
        }
      } catch {
        res.status(403).json({ error: 'Invalid origin.' });
        return;
      }
    }
  }

  next();
});

app.get('/api/health', async (req, res) => {
  const provider = parseProvider(req.query.provider);
  if (provider === 'openrouter') {
    const health = await checkOpenRouterHealth();
    res.json(health);
    return;
  }
  const health = await checkOllamaHealth();
  res.json(health);
});

app.post('/api/health', async (req, res) => {
  const body = (req.body ?? {}) as { provider?: unknown; apiKey?: unknown };
  const provider = parseProvider(body.provider);
  if (provider === 'openrouter') {
    const apiKey = sanitizeApiKey(body.apiKey);
    const health = await checkOpenRouterHealth(apiKey);
    res.json(health);
    return;
  }
  const health = await checkOllamaHealth();
  res.json(health);
});

app.post('/api/warmup', async (req, res) => {
  const body = (req.body ?? {}) as { provider?: unknown; model?: unknown };
  const provider = parseProvider(body.provider);
  if (provider !== 'ollama' || activeStreams > 0) {
    res.status(202).json({ ok: true, skipped: true });
    return;
  }

  const requestedModel = sanitizeModel(body.model);
  const health = await checkOllamaHealth();
  if (!health.connected) {
    res.status(202).json({ ok: false });
    return;
  }

  const model =
    requestedModel && health.models.includes(requestedModel) ? requestedModel : health.defaultModel;
  if (!model) {
    res.status(202).json({ ok: false });
    return;
  }

  // Fire-and-forget so the HTTP response returns immediately
  void preloadOllamaModel(model);
  res.status(202).json({ ok: true, model });
});

async function resolveProviderAndModel(params: {
  provider: AIProvider;
  requestedModel: string;
  apiKey?: string;
}): Promise<
  | { ok: true; model: string; resolvedApiKey?: string }
  | { ok: false; code: string; message: string }
> {
  const { provider, requestedModel, apiKey } = params;

  if (provider === 'openrouter') {
    const { apiKey: resolvedKey, isUserKey } = resolveOpenRouterApiKey(apiKey);
    if (!resolvedKey) {
      return {
        ok: false,
        code: 'OPENROUTER_KEY_MISSING',
        message: 'Please enter your OpenRouter API key to start a lesson.',
      };
    }

    const { models, defaultModel } = getConfiguredOpenRouterModels();
    const model = isUserKey
      ? requestedModel || defaultModel
      : requestedModel && models.includes(requestedModel)
        ? requestedModel
        : defaultModel;

    if (!model) {
      return {
        ok: false,
        code: 'NO_MODELS',
        message: 'No OpenRouter model is selected.',
      };
    }

    return { ok: true, model, resolvedApiKey: resolvedKey };
  }

  const health = await checkOllamaHealth();
  if (!health.connected) {
    return {
      ok: false,
      code: 'OLLAMA_OFFLINE',
      message: `Could not reach Ollama at ${health.baseUrl}. Start Ollama and try again, or switch to OpenRouter.`,
    };
  }

  const model =
    requestedModel && health.models.includes(requestedModel) ? requestedModel : health.defaultModel;

  if (!model) {
    return {
      ok: false,
      code: 'NO_MODELS',
      message:
        'Ollama is running, but no local models are installed. Pull a model (e.g., `ollama pull gemma4:e2b`) or switch to OpenRouter.',
    };
  }

  return { ok: true, model };
}

function formatTimingSummary(metrics?: StreamMetrics): string {
  if (!metrics) return '';
  const parts: string[] = [];
  const kb = (metrics.articleChars / 1000).toFixed(1);
  parts.push(
    metrics.numCtx ? `article=${kb}k chars (num_ctx=${metrics.numCtx})` : `article=${kb}k chars`,
  );
  if (metrics.ttftMs !== undefined) {
    const sub: string[] = [];
    if (metrics.loadMs !== undefined && metrics.loadMs > 0) sub.push(`load=${metrics.loadMs}ms`);
    if (metrics.promptEvalMs !== undefined) {
      sub.push(
        metrics.promptTokens !== undefined
          ? `prefill=${metrics.promptEvalMs}ms/${metrics.promptTokens}tok`
          : `prefill=${metrics.promptEvalMs}ms`,
      );
    }
    parts.push(
      sub.length > 0 ? `ttft=${metrics.ttftMs}ms (${sub.join(', ')})` : `ttft=${metrics.ttftMs}ms`,
    );
  }
  if (metrics.evalTokens && metrics.evalMs && metrics.evalMs > 0) {
    const tokPerSec = (metrics.evalTokens / (metrics.evalMs / 1000)).toFixed(1);
    parts.push(`gen=${tokPerSec} tok/s`);
  }
  return parts.join(' | ');
}

interface LearnParams {
  topic: string;
  requestedModel: string;
  provider: AIProvider;
  apiKey?: string;
  depth: LessonDepth;
  pageId?: number;
}

async function handleLearnStream(req: Request, res: Response, params: LearnParams): Promise<void> {
  const { topic, requestedModel, provider, apiKey, depth, pageId } = params;

  if (!topic && !pageId) {
    res.status(400).json({ error: 'Please provide a topic to learn.' });
    return;
  }
  if (topic.length > MAX_TOPIC_LENGTH) {
    res.status(400).json({ error: `Topic must be ${MAX_TOPIC_LENGTH} characters or fewer.` });
    return;
  }
  if (activeStreams >= MAX_CONCURRENT_STREAMS) {
    res.status(429).json({ error: 'Too many active lessons running at once. Please wait a moment.' });
    return;
  }

  activeStreams++;
  let released = false;
  const releaseStream = () => {
    if (!released) {
      released = true;
      activeStreams = Math.max(0, activeStreams - 1);
    }
  };

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const controller = new AbortController();
  let closed = false;

  const sendEvent = (event: string, data: unknown) => {
    if (closed || res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true;
      controller.abort();
    }
  });

  const reqStart = performance.now();
  let resolvedModel = requestedModel || '(auto)';
  let resolvedTitle = topic || String(pageId ?? '');
  let wikiMs: number | undefined;
  let firstMorselMs: number | undefined;
  let llmMetrics: StreamMetrics | undefined;
  let emittedTotal = 0;

  try {
    const resolved = await resolveProviderAndModel({ provider, requestedModel, apiKey });
    if (!resolved.ok) {
      sendEvent('error', { code: resolved.code, message: resolved.message });
      res.end();
      return;
    }

    const { model, resolvedApiKey } = resolved;
    resolvedModel = model;

    sendEvent('status', { phase: 'searching', message: 'Finding the best Wikipedia article…' });

    const wikiStart = performance.now();
    const article = await findAndFetchWikipediaArticle(topic, pageId, controller.signal);
    wikiMs = Math.round(performance.now() - wikiStart);
    resolvedTitle = article.title;

    if (closed) return;

    sendEvent('article', {
      pageid: article.pageid,
      title: article.title,
      url: article.url,
      description: article.description,
      alternatives: article.alternatives,
      model,
      depth,
    });

    sendEvent('status', {
      phase: 'generating',
      message: `Crafting ${DEPTH_CONFIGS[depth].label.toLowerCase()} morsels with ${model}…`,
    });

    const relatedPromise = fetchRelatedWikipediaArticles(
      article.title,
      article.pageid,
      controller.signal,
    );

    const streamFn =
      provider === 'openrouter' ? streamMorselsFromOpenRouter : streamMorselsFromOllama;

    const total = await streamFn({
      topic: topic || article.title,
      articleTitle: article.title,
      articleContent: article.extract,
      model,
      depth,
      apiKey: resolvedApiKey,
      signal: controller.signal,
      onMorsel: (text, index) => {
        if (firstMorselMs === undefined) {
          firstMorselMs = Math.round(performance.now() - reqStart);
        }
        sendEvent('morsel', { index, text });
      },
      onMetrics: (m) => {
        llmMetrics = m;
      },
    });
    emittedTotal = total;

    if (closed) return;

    const related = await relatedPromise;
    if (!closed) {
      const suggestions = related.length > 0 ? related : article.alternatives;
      if (suggestions.length > 0) {
        sendEvent('related', { articles: suggestions });
      }
    }

    if (total === 0) {
      sendEvent('error', {
        code: 'EMPTY_GENERATION',
        message: `The model (${model}) didn't produce any readable sentences. Try again or pick another model.`,
      });
    } else {
      sendEvent('done', { total });
    }
  } catch (err) {
    if (closed || (err instanceof Error && err.name === 'AbortError')) {
      return;
    }

    if (err instanceof WikipediaNotFoundError) {
      sendEvent('error', {
        code: 'NOT_FOUND',
        message: err.message,
      });
    } else {
      const message =
        err instanceof Error ? err.message : 'Something went wrong while generating morsels.';
      sendEvent('error', {
        code: 'SERVER_ERROR',
        message,
      });
    }
  } finally {
    const totalMs = Math.round(performance.now() - reqStart);
    const segments = [
      wikiMs !== undefined ? `wiki=${wikiMs}ms` : null,
      formatTimingSummary(llmMetrics) || null,
      firstMorselMs !== undefined ? `firstMorsel=${firstMorselMs}ms` : null,
      `total=${totalMs}ms (${emittedTotal} morsels${closed ? ', aborted' : ''})`,
    ].filter(Boolean);
    console.log(
      `[learn] ${provider} ${resolvedModel} (${depth}) "${resolvedTitle}" | ${segments.join(' | ')}`,
    );
    releaseStream();
    if (!res.writableEnded) {
      res.end();
    }
  }
}

app.get('/api/learn', async (req, res) => {
  const topic = typeof req.query.topic === 'string' ? req.query.topic.trim() : '';
  const requestedModel = sanitizeModel(req.query.model);
  const provider = parseProvider(req.query.provider);
  const depth = parseLessonDepth(
    typeof req.query.depth === 'string' ? req.query.depth.trim().toLowerCase() : undefined,
  );
  const pageIdRaw = typeof req.query.pageid === 'string' ? Number(req.query.pageid) : undefined;
  const pageId =
    pageIdRaw && Number.isInteger(pageIdRaw) && pageIdRaw > 0 ? pageIdRaw : undefined;

  await handleLearnStream(req, res, { topic, requestedModel, provider, depth, pageId });
});

app.post('/api/learn', async (req, res) => {
  const body = (req.body ?? {}) as {
    topic?: unknown;
    model?: unknown;
    provider?: unknown;
    apiKey?: unknown;
    depth?: unknown;
    pageid?: unknown;
  };

  const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
  const requestedModel = sanitizeModel(body.model);
  const provider = parseProvider(body.provider);
  const apiKey = sanitizeApiKey(body.apiKey);
  const depth = parseLessonDepth(
    typeof body.depth === 'string' ? body.depth.trim().toLowerCase() : undefined,
  );
  const pageId =
    typeof body.pageid === 'number' && Number.isInteger(body.pageid) && body.pageid > 0
      ? body.pageid
      : undefined;

  await handleLearnStream(req, res, { topic, requestedModel, provider, apiKey, depth, pageId });
});

app.post('/api/followup', async (req, res) => {
  const body = (req.body ?? {}) as {
    pageid?: unknown;
    question?: unknown;
    morselText?: unknown;
    morselIndex?: unknown;
    history?: unknown;
    model?: unknown;
    provider?: unknown;
    apiKey?: unknown;
  };

  const pageId =
    typeof body.pageid === 'number' && Number.isInteger(body.pageid) && body.pageid > 0
      ? body.pageid
      : undefined;
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  const requestedModel = sanitizeModel(body.model);
  const provider = parseProvider(body.provider);
  const apiKey = sanitizeApiKey(body.apiKey);
  const morselText =
    typeof body.morselText === 'string'
      ? body.morselText.trim().slice(0, MAX_MORSEL_TEXT_LENGTH)
      : undefined;
  const morselIndex =
    typeof body.morselIndex === 'number' &&
    Number.isInteger(body.morselIndex) &&
    body.morselIndex >= 0
      ? body.morselIndex
      : undefined;
  const history = Array.isArray(body.history) ? (body.history as FollowUpTurn[]) : [];

  if (!pageId) {
    res.status(400).json({ error: 'Missing Wikipedia article pageid.' });
    return;
  }
  if (!question) {
    res.status(400).json({ error: 'Please enter a question.' });
    return;
  }
  if (question.length > MAX_QUESTION_LENGTH) {
    res.status(400).json({ error: `Question must be ${MAX_QUESTION_LENGTH} characters or fewer.` });
    return;
  }
  if (activeStreams >= MAX_CONCURRENT_STREAMS) {
    res.status(429).json({ error: 'Too many active requests running at once. Please wait a moment.' });
    return;
  }

  activeStreams++;
  let released = false;
  const releaseStream = () => {
    if (!released) {
      released = true;
      activeStreams = Math.max(0, activeStreams - 1);
    }
  };

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const controller = new AbortController();
  let closed = false;

  const sendEvent = (event: string, data: unknown) => {
    if (closed || res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true;
      controller.abort();
    }
  });

  const reqStart = performance.now();
  let resolvedModel = requestedModel || '(auto)';
  let resolvedTitle = String(pageId);
  let wikiMs: number | undefined;
  let firstTokenMs: number | undefined;
  let llmMetrics: StreamMetrics | undefined;

  try {
    const resolved = await resolveProviderAndModel({ provider, requestedModel, apiKey });
    if (!resolved.ok) {
      sendEvent('error', { code: resolved.code, message: resolved.message });
      res.end();
      return;
    }

    const { model, resolvedApiKey } = resolved;
    resolvedModel = model;

    const wikiStart = performance.now();
    const article = await getCachedOrFetchArticle(pageId, controller.signal);
    wikiMs = Math.round(performance.now() - wikiStart);
    resolvedTitle = article.title;
    if (closed) return;

    const streamFn =
      provider === 'openrouter' ? streamFollowUpFromOpenRouter : streamFollowUpFromOllama;

    const answer = await streamFn({
      articleTitle: article.title,
      articleContent: article.extract,
      question,
      morselText,
      morselIndex,
      history,
      model,
      apiKey: resolvedApiKey,
      signal: controller.signal,
      onToken: (token) => {
        if (firstTokenMs === undefined) {
          firstTokenMs = Math.round(performance.now() - reqStart);
        }
        sendEvent('token', { text: token });
      },
      onMetrics: (m) => {
        llmMetrics = m;
      },
    });

    if (closed) return;

    if (!answer) {
      sendEvent('error', {
        code: 'EMPTY_GENERATION',
        message: `The model (${model}) didn't return an answer. Try asking again.`,
      });
    } else {
      sendEvent('done', { ok: true });
    }
  } catch (err) {
    if (closed || (err instanceof Error && err.name === 'AbortError')) {
      return;
    }
    const message =
      err instanceof Error ? err.message : 'Something went wrong answering your question.';
    sendEvent('error', { code: 'SERVER_ERROR', message });
  } finally {
    const totalMs = Math.round(performance.now() - reqStart);
    const segments = [
      wikiMs !== undefined ? `wiki=${wikiMs}ms` : null,
      formatTimingSummary(llmMetrics) || null,
      firstTokenMs !== undefined ? `firstToken=${firstTokenMs}ms` : null,
      `total=${totalMs}ms${closed ? ' (aborted)' : ''}`,
    ].filter(Boolean);
    console.log(
      `[followup] ${provider} ${resolvedModel} "${resolvedTitle}" | ${segments.join(' | ')}`,
    );
    releaseStream();
    if (!res.writableEnded) {
      res.end();
    }
  }
});

// Serve built frontend in production when dist/ exists
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(PORT, HOST, () => {
  console.log(`Morsel API server listening on http://${HOST}:${PORT}`);
  if (HOST === '0.0.0.0' || HOST === '::') {
    for (const addrs of Object.values(os.networkInterfaces())) {
      for (const addr of addrs ?? []) {
        if (addr.family === 'IPv4' && !addr.internal) {
          console.log(`  Network: http://${addr.address}:${PORT}`);
        }
      }
    }
  }
});
