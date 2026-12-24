import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { AIProvider, ArticleInfo, MorselItem } from '../types';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  morselIndex?: number;
}

interface FollowUpDrawerProps {
  open: boolean;
  onClose: () => void;
  article: ArticleInfo;
  activeMorsel: MorselItem | null;
  provider: AIProvider;
  selectedModel: string;
  openRouterApiKey: string;
}

const MORSEL_STARTERS = [
  'Explain this simpler',
  'Give a concrete example',
  'Why does this happen?',
];

const ARTICLE_STARTERS = [
  'What is the biggest takeaway?',
  'What is a common misconception?',
  'How did this get started?',
];

export function FollowUpDrawer({
  open,
  onClose,
  article,
  activeMorsel,
  provider,
  selectedModel,
  openRouterApiKey,
}: FollowUpDrawerProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [useMorselContext, setUseMorselContext] = useState(true);

  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);

  // Reset conversation whenever the learner moves to a different Wikipedia article
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setMessages([]);
    setInput('');
    setIsStreaming(false);
    setError(null);
    setUseMorselContext(true);
  }, [article.pageid]);

  // Re-attach morsel context when user navigates to a new morsel
  useEffect(() => {
    if (activeMorsel) {
      setUseMorselContext(true);
    }
  }, [activeMorsel?.index]);

  // Abort on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Focus input when opened
  useEffect(() => {
    if (open) {
      const id = window.setTimeout(() => inputRef.current?.focus(), 60);
      return () => window.clearTimeout(id);
    }
  }, [open]);

  // Auto-scroll to latest message
  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, isStreaming]);

  const askQuestion = useCallback(
    async (rawQuestion: string) => {
      const question = rawQuestion.trim();
      if (!question || isStreaming) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const attachedMorsel = useMorselContext ? activeMorsel : null;
      const history = messages
        .filter((m) => m.content.trim().length > 0)
        .map((m) => ({ role: m.role, content: m.content }));

      const userId = `u-${Date.now()}`;
      const assistantId = `a-${Date.now() + 1}`;

      setInput('');
      setError(null);
      setIsStreaming(true);
      setMessages((prev) => [
        ...prev,
        {
          id: userId,
          role: 'user',
          content: question,
          morselIndex: attachedMorsel?.index,
        },
        {
          id: assistantId,
          role: 'assistant',
          content: '',
        },
      ]);

      try {
        const res = await fetch('/api/followup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pageid: article.pageid,
            question,
            morselText: attachedMorsel?.text,
            morselIndex: attachedMorsel?.index,
            history,
            provider,
            model: selectedModel || article.model,
            apiKey: provider === 'openrouter' ? openRouterApiKey || undefined : undefined,
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const errBody = await res.json().catch(() => null) as { error?: string } | null;
          throw new Error(errBody?.error || `Request failed (${res.status})`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';

          for (const block of blocks) {
            const eventMatch = block.match(/^event:\s*(.+)$/m);
            const dataMatch = block.match(/^data:\s*(.+)$/m);
            if (!eventMatch || !dataMatch) continue;

            const ev = eventMatch[1].trim();
            const data = JSON.parse(dataMatch[1]) as { text?: string; message?: string };

            if (ev === 'token' && data.text) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, content: m.content + data.text } : m,
                ),
              );
            } else if (ev === 'error') {
              throw new Error(data.message || 'Could not answer your question.');
            }
          }
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        const message = err instanceof Error ? err.message : 'Something went wrong.';
        setError(message);
        setMessages((prev) => prev.filter((m) => !(m.id === assistantId && !m.content)));
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setIsStreaming(false);
      }
    },
    [activeMorsel, article.model, article.pageid, isStreaming, messages, openRouterApiKey, provider, selectedModel, useMorselContext],
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void askQuestion(input);
  };

  if (!open) return null;

  const attachedMorsel = useMorselContext ? activeMorsel : null;
  const starters = attachedMorsel ? MORSEL_STARTERS : ARTICLE_STARTERS;

  return (
    <div className="followup-backdrop" onClick={onClose} role="presentation">
      <aside
        className="followup-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`Ask about ${article.title}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="followup-header">
          <div className="followup-header__meta">
            <span className="followup-header__eyebrow">Ask about</span>
            <h2 className="followup-header__title">{article.title}</h2>
          </div>
          <div className="followup-header__actions">
            {messages.length > 0 && !isStreaming && (
              <button
                type="button"
                className="ghost-btn"
                onClick={() => {
                  setMessages([]);
                  setError(null);
                }}
              >
                Clear
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label="Close questions"
              title="Close (Esc)"
            >
              ✕
            </button>
          </div>
        </div>

        {attachedMorsel && (
          <div className="followup-context">
            <div className="followup-context__body">
              <span className="followup-context__label">
                Morsel {String(attachedMorsel.index + 1).padStart(2, '0')}
              </span>
              <p className="followup-context__quote">“{attachedMorsel.text}”</p>
            </div>
            <button
              type="button"
              className="followup-context__dismiss"
              onClick={() => setUseMorselContext(false)}
              title="Ask about the whole article instead"
              aria-label="Clear morsel focus"
            >
              ✕
            </button>
          </div>
        )}

        <div className="followup-thread">
          {messages.length === 0 ? (
            <div className="followup-empty">
              <p className="followup-empty__text">
                Answers are grounded in the full Wikipedia article for{' '}
                <strong>{article.title}</strong>.
              </p>
              <div className="followup-starters">
                {starters.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="suggestion-chip"
                    onClick={() => void askQuestion(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`followup-msg followup-msg--${msg.role}`}
              >
                {msg.role === 'user' && msg.morselIndex !== undefined && (
                  <span className="followup-msg__tag">
                    Re: Morsel {String(msg.morselIndex + 1).padStart(2, '0')}
                  </span>
                )}
                <p className="followup-msg__text">
                  {msg.content || (
                    <span className="followup-thinking">Thinking…</span>
                  )}
                </p>
              </div>
            ))
          )}

          {error && (
            <div className="followup-error" role="alert">
              {error}
            </div>
          )}
          <div ref={threadEndRef} />
        </div>

        <form className="followup-form" onSubmit={handleSubmit}>
          <input
            ref={inputRef}
            type="text"
            className="topic-input topic-input--compact"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              attachedMorsel
                ? 'Ask about this morsel or the article…'
                : `Ask anything about ${article.title}…`
            }
            disabled={isStreaming}
            aria-label="Ask a follow-up question"
          />
          <button
            type="submit"
            className="topic-submit topic-submit--compact"
            disabled={isStreaming || !input.trim()}
            aria-label="Send question"
          >
            →
          </button>
        </form>
      </aside>
    </div>
  );
}
