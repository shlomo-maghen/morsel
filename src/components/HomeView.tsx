import { FormEvent, useEffect, useRef, useState } from 'react';
import type { LessonDepth, OllamaHealth, ViewMode } from '../types';
import { DEPTH_OPTIONS, DepthPicker } from './DepthPicker';
import { ModelPicker } from './ModelPicker';
import { VIEW_MODE_OPTIONS, ViewModePicker } from './ViewModePicker';

const SUGGESTED_TOPICS = [
  'Octopus intelligence',
  'How CRISPR works',
  'Byzantine Empire',
  'Quantum entanglement',
  'Sourdough fermentation',
];

interface HomeViewProps {
  health: OllamaHealth | null;
  selectedModel: string;
  onSelectModel: (model: string) => void;
  depth: LessonDepth;
  onSelectDepth: (depth: LessonDepth) => void;
  viewMode: ViewMode;
  onSelectViewMode: (mode: ViewMode) => void;
  onRefreshHealth: () => void;
  onSubmitTopic: (topic: string) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export function HomeView({
  health,
  selectedModel,
  onSelectModel,
  depth,
  onSelectDepth,
  viewMode,
  onSelectViewMode,
  onRefreshHealth,
  onSubmitTopic,
  theme,
  onToggleTheme,
}: HomeViewProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const currentDepthMeta = DEPTH_OPTIONS.find((d) => d.value === depth);
  const currentModeMeta = VIEW_MODE_OPTIONS.find((m) => m.value === viewMode);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    onSubmitTopic(trimmed);
  };

  const canSubmit = query.trim().length > 0 && (health?.connected ?? true);

  return (
    <div className="home-screen">
      <header className="top-bar top-bar--static">
        <div className="brand">morsel</div>
        <div className="top-bar__right">
          <ModelPicker
            health={health}
            selectedModel={selectedModel}
            onSelectModel={onSelectModel}
            onRefresh={onRefreshHealth}
          />
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            title={theme === 'light' ? 'Dark mode' : 'Light mode'}
          >
            {theme === 'light' ? '☾' : '☀'}
          </button>
        </div>
      </header>

      <main className="home-main">
        <div className="home-card">
          <h1 className="home-title">What do you want to learn?</h1>
          <p className="home-subtitle">
            One sentence at a time, distilled from Wikipedia by your local model.
          </p>

          <form className="topic-form" onSubmit={handleSubmit}>
            <input
              ref={inputRef}
              type="text"
              className="topic-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g., How photosynthesis works, Silk Road, Black holes…"
              aria-label="What do you want to learn?"
              autoComplete="off"
            />
            <button type="submit" className="topic-submit" disabled={!canSubmit}>
              <span>Learn</span>
              <span aria-hidden="true">→</span>
            </button>
          </form>

          <div className="depth-row">
            <div className="home-controls-row">
              <DepthPicker value={depth} onChange={onSelectDepth} />
              <ViewModePicker value={viewMode} onChange={onSelectViewMode} />
            </div>
            {(currentDepthMeta || currentModeMeta) && (
              <span className="depth-hint">
                {[currentDepthMeta?.hint, currentModeMeta?.hint].filter(Boolean).join(' · ')}
              </span>
            )}
          </div>

          {health && !health.connected && (
            <div className="offline-banner" role="status">
              <p>
                <strong>Ollama isn&apos;t running</strong> at <code>{health.baseUrl}</code>. Start it
                with <code>ollama serve</code> (or open the Ollama app), then click retry.
              </p>
              <button type="button" className="ghost-btn" onClick={onRefreshHealth}>
                Check again
              </button>
            </div>
          )}

          <div className="suggestions" aria-label="Example topics">
            {SUGGESTED_TOPICS.map((item) => (
              <button
                key={item}
                type="button"
                className="suggestion-chip"
                disabled={health !== null && !health.connected}
                onClick={() => onSubmitTopic(item)}
              >
                {item}
              </button>
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}
