import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ArticleAlternative,
  ArticleInfo,
  LessonDepth,
  MorselItem,
  StreamError,
  StreamPhase,
} from '../types';

export interface UseMorselStreamResult {
  phase: StreamPhase;
  statusMessage: string;
  topic: string;
  article: ArticleInfo | null;
  relatedArticles: ArticleAlternative[];
  morsels: MorselItem[];
  error: StreamError | null;
  startLearning: (topic: string, model?: string, pageId?: number, depth?: LessonDepth) => void;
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

  const eventSourceRef = useRef<EventSource | null>(null);

  const closeCurrent = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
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
    (nextTopic: string, model?: string, pageId?: number, depth: LessonDepth = 'medium') => {
      const cleaned = nextTopic.trim();
      if (!cleaned && !pageId) return;

      closeCurrent();

      setTopic(cleaned);
      setArticle(null);
      setRelatedArticles([]);
      setMorsels([]);
      setError(null);
      setPhase('searching');
      setStatusMessage('Finding the best Wikipedia article…');

      const params = new URLSearchParams();
      if (cleaned) params.set('topic', cleaned);
      if (model) params.set('model', model);
      if (pageId) params.set('pageid', String(pageId));
      params.set('depth', depth);

      const es = new EventSource(`/api/learn?${params.toString()}`);
      eventSourceRef.current = es;

      let finishedNormally = false;

      es.addEventListener('status', (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as { phase: StreamPhase; message: string };
          setPhase(data.phase);
          setStatusMessage(data.message);
        } catch {
          // ignore malformed status
        }
      });

      es.addEventListener('article', (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as ArticleInfo;
          setArticle(data);
        } catch {
          // ignore
        }
      });

      es.addEventListener('related', (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as { articles?: ArticleAlternative[] };
          if (Array.isArray(data.articles)) {
            setRelatedArticles(data.articles);
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('morsel', (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as MorselItem;
          setMorsels((prev) => {
            if (prev.some((m) => m.index === data.index)) return prev;
            return [...prev, data];
          });
        } catch {
          // ignore
        }
      });

      es.addEventListener('done', () => {
        finishedNormally = true;
        setPhase('done');
        setStatusMessage('');
        es.close();
        if (eventSourceRef.current === es) {
          eventSourceRef.current = null;
        }
      });

      es.addEventListener('error', (ev) => {
        // Custom server-sent error event includes data
        const msgEvent = ev as MessageEvent;
        if (typeof msgEvent.data === 'string' && msgEvent.data.length > 0) {
          finishedNormally = true;
          try {
            const parsed = JSON.parse(msgEvent.data) as StreamError;
            setError(parsed);
          } catch {
            setError({ code: 'SERVER_ERROR', message: 'Something went wrong while generating morsels.' });
          }
          setPhase('error');
          es.close();
          if (eventSourceRef.current === es) {
            eventSourceRef.current = null;
          }
        }
      });

      es.onerror = () => {
        if (finishedNormally) return;
        es.close();
        if (eventSourceRef.current === es) {
          eventSourceRef.current = null;
        }
        setError({
          code: 'CONNECTION_LOST',
          message: 'Lost connection to the local server. Make sure the Morsel backend and Ollama are running.',
        });
        setPhase('error');
      };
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
