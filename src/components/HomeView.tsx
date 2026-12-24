import { FormEvent, useEffect, useRef, useState } from 'react';
import type { AIProvider, LessonDepth, ProviderHealth } from '../types';
import { DEPTH_OPTIONS, DepthPicker } from './DepthPicker';
import { ModelPicker } from './ModelPicker';

const SUGGESTED_TOPICS = [
  'Octopus intelligence',
  'How CRISPR works',
  'Byzantine Empire',
  'Quantum entanglement',
  'Sourdough fermentation',
];

interface HomeViewProps {
  provider: AIProvider;
  onSelectProvider: (provider: AIProvider) => void;
  health: ProviderHealth | null;
  selectedModel: string;
  onSelectModel: (model: string) => void;
  openRouterApiKey: string;
  onSaveOpenRouterConfig: (apiKey: string, customModel?: string) => void;
  depth: LessonDepth;
  onSelectDepth: (depth: LessonDepth) => void;
  onRefreshHealth: () => void;
  onSubmitTopic: (topic: string) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export function HomeView({
  provider,
  onSelectProvider,
  health,
  selectedModel,
  onSelectModel,
  openRouterApiKey,
  onSaveOpenRouterConfig,
  depth,
  onSelectDepth,
  onRefreshHealth,
  onSubmitTopic,
  theme,
  onToggleTheme,
}: HomeViewProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const currentDepthMeta = DEPTH_OPTIONS.find((d) => d.value === depth);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    onSubmitTopic(trimmed);
  };

  const providerMatchesHealth = health !== null && health.provider === provider;
  const isConnected = providerMatchesHealth ? health.connected : false;
  const canSubmit = query.trim().length > 0 && (providerMatchesHealth ? health.connected : true);

  return (
    <div className="home-screen">
      <header className="top-bar top-bar--static">
        <div className="brand">morsel</div>
        <div className="top-bar__right">
          <ModelPicker
            provider={provider}
            onSelectProvider={onSelectProvider}
            health={health}
            selectedModel={selectedModel}
            onSelectModel={onSelectModel}
            openRouterApiKey={openRouterApiKey}
            onSaveOpenRouterConfig={onSaveOpenRouterConfig}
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
            {provider === 'openrouter'
              ? 'One sentence at a time, distilled from Wikipedia with OpenRouter.'
              : 'One sentence at a time, distilled from Wikipedia by your local model.'}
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
            <DepthPicker value={depth} onChange={onSelectDepth} />
            {currentDepthMeta && <span className="depth-hint">{currentDepthMeta.hint}</span>}
          </div>

          {provider === 'ollama' && providerMatchesHealth && !health.connected && (
            <div className="offline-banner" role="status">
              <p>
                <strong>Ollama isn&apos;t running</strong> at <code>{health.baseUrl}</code>. Start it
                with <code>ollama serve</code> (or open the Ollama app), or switch to OpenRouter in
                the top right.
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
                disabled={providerMatchesHealth && !isConnected}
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
