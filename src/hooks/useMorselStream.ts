import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AIProvider,
  ArticleAlternative,
  ArticleInfo,
  LessonDepth,
  MorselItem,
  StreamError,
  StreamPhase,
} from '../types';

export interface StartLearningOptions {
  topic: string;
  provider: AIProvider;
  model?: string;
  apiKey?: string;
  pageId?: number;
  depth?: LessonDepth;
}

export interface UseMorselStreamResult {
  phase: StreamPhase;
  statusMessage: string;
  topic: string;
  article: ArticleInfo | null;
  relatedArticles: ArticleAlternative[];
  morsels: MorselItem[];
  error: StreamError | null;
  startLearning: (options: StartLearningOptions) => void;
  reset: () => void;
}

export function useMorselStream(): UseMorselStreamResult {
  const [phase, setPhase] = useState<StreamPhase>('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [topic, setTopic] = useState('');
  const [article, setArticle] = useState<ArticleInfo | null>(null);
  const [relatedArticles, setRelatedArticles] = useState<ArticleAlternative[]>([]);
  const [morsels, setMorsels] = useState<MorselItem[]>([]);
  const [error, setError] = useState<StreamError | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const closeCurrent = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => closeCurrent();
  }, [closeCurrent]);

  const reset = useCallback(() => {
    closeCurrent();
    setPhase('idle');
    setStatusMessage('');
    setTopic('');
    setArticle(null);
    setRelatedArticles([]);
    setMorsels([]);
    setError(null);
  }, [closeCurrent]);

  const startLearning = useCallback(
    (options: StartLearningOptions) => {
      const { topic: nextTopic, provider, model, apiKey, pageId, depth = 'medium' } = options;
      const cleaned = nextTopic.trim();
      if (!cleaned && !pageId) return;

      closeCurrent();

      const controller = new AbortController();
      abortRef.current = controller;

      setTopic(cleaned);
      setArticle(null);
      setRelatedArticles([]);
      setMorsels([]);
      setError(null);
      setPhase('searching');
      setStatusMessage('Finding the best Wikipedia article…');

      void (async () => {
        let finishedNormally = false;

        try {
          const res = await fetch('/api/learn', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              topic: cleaned || undefined,
              pageid: pageId,
              depth,
              provider,
              model: model || undefined,
              apiKey: provider === 'openrouter' ? apiKey || undefined : undefined,
            }),
            signal: controller.signal,
          });

          if (!res.ok || !res.body) {
            const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
            throw new Error(errBody?.error || `Request failed (${res.status})`);
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          const processBlock = (block: string) => {
            const eventMatch = block.match(/^event:\s*(.+)$/m);
            const dataMatch = block.match(/^data:\s*(.+)$/m);
            if (!eventMatch || !dataMatch) return;

            const ev = eventMatch[1].trim();
            const rawData = dataMatch[1];

            if (ev === 'status') {
              try {
                const data = JSON.parse(rawData) as { phase: StreamPhase; message: string };
                setPhase(data.phase);
                setStatusMessage(data.message);
              } catch {
                // ignore malformed status
              }
            } else if (ev === 'article') {
              try {
                const data = JSON.parse(rawData) as ArticleInfo;
                setArticle(data);
              } catch {
                // ignore
              }
            } else if (ev === 'related') {
              try {
                const data = JSON.parse(rawData) as { articles?: ArticleAlternative[] };
                if (Array.isArray(data.articles)) {
                  setRelatedArticles(data.articles);
                }
              } catch {
                // ignore
              }
            } else if (ev === 'morsel') {
              try {
                const data = JSON.parse(rawData) as MorselItem;
                setMorsels((prev) => {
                  if (prev.some((m) => m.index === data.index)) return prev;
                  return [...prev, data];
                });
              } catch {
                // ignore
              }
            } else if (ev === 'done') {
              finishedNormally = true;
              setPhase('done');
              setStatusMessage('');
            } else if (ev === 'error') {
              finishedNormally = true;
              try {
                const parsed = JSON.parse(rawData) as StreamError;
                setError(parsed);
              } catch {
                setError({
                  code: 'SERVER_ERROR',
                  message: 'Something went wrong while generating morsels.',
                });
              }
              setPhase('error');
            }
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split('\n\n');
            buffer = blocks.pop() ?? '';

            for (const block of blocks) {
              if (block.trim()) processBlock(block);
            }
          }

          if (buffer.trim()) {
            processBlock(buffer);
          }

          if (!finishedNormally && !controller.signal.aborted) {
            setError({
              code: 'CONNECTION_LOST',
              message: 'The stream ended unexpectedly. Please try again.',
            });
            setPhase('error');
          }
        } catch (err) {
          if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            return;
          }
          const message =
            err instanceof Error ? err.message : 'Lost connection to the server. Please try again.';
          setError({ code: 'SERVER_ERROR', message });
          setPhase('error');
        } finally {
          if (abortRef.current === controller) {
            abortRef.current = null;
          }
        }
      })();
    },
    [closeCurrent],
  );

  return {
    phase,
    statusMessage,
    topic,
    article,
    relatedArticles,
    morsels,
    error,
    startLearning,
    reset,
  };
}
