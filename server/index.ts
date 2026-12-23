import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkOllamaHealth,
  DEPTH_CONFIGS,
  type FollowUpTurn,
  parseLessonDepth,
  streamFollowUpFromOllama,
  streamMorselsFromOllama,
} from './ollama.js';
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
const HOST = parseHostArg(process.argv.slice(2)) || process.env.HOST || 'localhost';
const PORT = Number(process.env.PORT || 3001);
const IS_LOOPBACK_HOST = HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1';

const MAX_TOPIC_LENGTH = 200;
const MAX_QUESTION_LENGTH = 1000;
const MAX_MORSEL_TEXT_LENGTH = 600;
const MAX_CONCURRENT_STREAMS = 4;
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

app.use(express.json({ limit: '64kb' }));

// Protect local API endpoints from DNS rebinding and cross-site drive-by requests
app.use('/api', (req, res, next) => {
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

    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite === 'cross-site') {
      res.status(403).json({ error: 'Cross-site requests are not allowed.' });
      return;
    }
  }

  next();
});

app.get('/api/health', async (_req, res) => {
  const health = await checkOllamaHealth();
  res.json(health);
});

app.get('/api/learn', async (req, res) => {
  const topic = typeof req.query.topic === 'string' ? req.query.topic.trim() : '';
  const requestedModel = typeof req.query.model === 'string' ? req.query.model.trim() : '';
  const depth = parseLessonDepth(typeof req.query.depth === 'string' ? req.query.depth.trim().toLowerCase() : undefined);
  const pageIdRaw = typeof req.query.pageid === 'string' ? Number(req.query.pageid) : undefined;
  const pageId = pageIdRaw && Number.isInteger(pageIdRaw) && pageIdRaw > 0 ? pageIdRaw : undefined;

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

  try {
    const health = await checkOllamaHealth();
    if (!health.connected) {
      sendEvent('error', {
        code: 'OLLAMA_OFFLINE',
        message: `Could not reach Ollama at ${health.baseUrl}. Start Ollama and try again.`,
      });
      res.end();
      return;
    }

    const model =
      requestedModel && health.models.includes(requestedModel)
        ? requestedModel
        : health.defaultModel;

    if (!model) {
      sendEvent('error', {
        code: 'NO_MODELS',
        message: 'Ollama is running, but no local models are installed. Pull a model (e.g., `ollama pull gemma4:e2b`).',
      });
      res.end();
      return;
    }

    sendEvent('status', { phase: 'searching', message: 'Finding the best Wikipedia article…' });

    const article = await findAndFetchWikipediaArticle(topic, pageId, controller.signal);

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

    // Fetch related articles in the background while Ollama streams morsels
    const relatedPromise = fetchRelatedWikipediaArticles(
      article.title,
      article.pageid,
      controller.signal,
    );

    const total = await streamMorselsFromOllama({
      topic: topic || article.title,
      articleTitle: article.title,
      articleContent: article.extract,
      model,
      depth,
      signal: controller.signal,
      onMorsel: (text, index) => {
        sendEvent('morsel', { index, text });
      },
    });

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
      const message = err instanceof Error ? err.message : 'Something went wrong while generating morsels.';
      sendEvent('error', {
        code: 'SERVER_ERROR',
        message,
      });
    }
  } finally {
    releaseStream();
    if (!res.writableEnded) {
      res.end();
    }
  }
});

app.post('/api/followup', async (req, res) => {
  const body = (req.body ?? {}) as {
    pageid?: unknown;
    question?: unknown;
    morselText?: unknown;
    morselIndex?: unknown;
    history?: unknown;
    model?: unknown;
  };

  const pageId = typeof body.pageid === 'number' && Number.isInteger(body.pageid) && body.pageid > 0
    ? body.pageid
    : undefined;
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  const requestedModel = typeof body.model === 'string' ? body.model.trim() : '';
  const morselText =
    typeof body.morselText === 'string'
      ? body.morselText.trim().slice(0, MAX_MORSEL_TEXT_LENGTH)
      : undefined;
  const morselIndex =
    typeof body.morselIndex === 'number' && Number.isInteger(body.morselIndex) && body.morselIndex >= 0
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

  try {
    const health = await checkOllamaHealth();
    if (!health.connected) {
      sendEvent('error', {
        code: 'OLLAMA_OFFLINE',
        message: `Could not reach Ollama at ${health.baseUrl}. Start Ollama and try again.`,
      });
      res.end();
      return;
    }

    const model =
      requestedModel && health.models.includes(requestedModel)
        ? requestedModel
        : health.defaultModel;

    if (!model) {
      sendEvent('error', {
        code: 'NO_MODELS',
        message: 'Ollama is running, but no local models are installed.',
      });
      res.end();
      return;
    }

    const article = await getCachedOrFetchArticle(pageId, controller.signal);
    if (closed) return;

    const answer = await streamFollowUpFromOllama({
      articleTitle: article.title,
      articleContent: article.extract,
      question,
      morselText,
      morselIndex,
      history,
      model,
      signal: controller.signal,
      onToken: (token) => {
        sendEvent('token', { text: token });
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
    const message = err instanceof Error ? err.message : 'Something went wrong answering your question.';
    sendEvent('error', { code: 'SERVER_ERROR', message });
  } finally {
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
