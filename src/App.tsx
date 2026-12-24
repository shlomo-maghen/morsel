import { useCallback, useEffect, useState } from 'react';
import { HomeView } from './components/HomeView';
import { MorselFeed } from './components/MorselFeed';
import { useMorselStream } from './hooks/useMorselStream';
import type { LessonDepth, OllamaHealth, ViewMode } from './types';

function getInitialTheme(): 'light' | 'dark' {
  const stored = localStorage.getItem('morsel-theme');
  if (stored === 'light' || stored === 'dark') return stored;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getInitialDepth(): LessonDepth {
  const stored = localStorage.getItem('morsel-depth');
  if (stored === 'quick' || stored === 'medium' || stored === 'deep') return stored;
  return 'medium';
}

function getInitialViewMode(): ViewMode {
  const stored = localStorage.getItem('morsel-view-mode');
  if (stored === 'feed' || stored === 'tree') return stored;
  return 'feed';
}

export function App() {
  const [health, setHealth] = useState<OllamaHealth | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>(
    () => localStorage.getItem('morsel-model') || '',
  );
  const [depth, setDepth] = useState<LessonDepth>(getInitialDepth);
  const [viewMode, setViewMode] = useState<ViewMode>(getInitialViewMode);
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);

  const stream = useMorselStream();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('morsel-theme', theme);
  }, [theme]);

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/health');
      const data = (await res.json()) as OllamaHealth;
      setHealth(data);

      setSelectedModel((current) => {
        if (current && data.models.includes(current)) {
          return current;
        }
        const next = data.defaultModel ?? data.models[0] ?? '';
        if (next) localStorage.setItem('morsel-model', next);
        return next;
      });
    } catch {
      setHealth({
        connected: false,
        baseUrl: 'http://127.0.0.1:11434',
        models: [],
        defaultModel: null,
      });
    }
  }, []);

  useEffect(() => {
    void fetchHealth();
  }, [fetchHealth]);

  const handleSelectModel = (model: string) => {
    setSelectedModel(model);
    localStorage.setItem('morsel-model', model);

    // If currently reading a topic, regenerate with the newly selected model
    if (stream.phase !== 'idle' && (stream.article?.pageid || stream.topic)) {
      stream.startLearning(stream.topic, model, stream.article?.pageid, depth);
    }
  };

  const handleSelectDepth = (nextDepth: LessonDepth) => {
    if (nextDepth === depth) return;
    setDepth(nextDepth);
    localStorage.setItem('morsel-depth', nextDepth);

    // If currently reading a topic, regenerate at the newly selected depth
    if (stream.phase !== 'idle' && (stream.article?.pageid || stream.topic)) {
      stream.startLearning(
        stream.topic,
        selectedModel || undefined,
        stream.article?.pageid,
        nextDepth,
      );
    }
  };

  const handleSelectViewMode = (nextMode: ViewMode) => {
    setViewMode(nextMode);
    localStorage.setItem('morsel-view-mode', nextMode);
  };

  const handleSubmitTopic = (topic: string) => {
    stream.startLearning(topic, selectedModel || undefined, undefined, depth);
  };

  const handleSwitchArticle = (pageId: number) => {
    stream.startLearning(stream.topic, selectedModel || undefined, pageId, depth);
  };

  const handleSelectRelated = (title: string, pageId: number) => {
    stream.startLearning(title, selectedModel || undefined, pageId, depth);
  };

  const handleRetry = () => {
    void fetchHealth();
    stream.startLearning(stream.topic, selectedModel || undefined, stream.article?.pageid, depth);
  };

  const toggleTheme = () => setTheme((t) => (t === 'light' ? 'dark' : 'light'));

  if (stream.phase === 'idle') {
    return (
      <HomeView
        health={health}
        selectedModel={selectedModel}
        onSelectModel={handleSelectModel}
        depth={depth}
        onSelectDepth={handleSelectDepth}
        viewMode={viewMode}
        onSelectViewMode={handleSelectViewMode}
        onRefreshHealth={fetchHealth}
        onSubmitTopic={handleSubmitTopic}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    );
  }

  return (
    <MorselFeed
      topic={stream.topic}
      phase={stream.phase}
      statusMessage={stream.statusMessage}
      article={stream.article}
      relatedArticles={stream.relatedArticles}
      morsels={stream.morsels}
      error={stream.error}
      health={health}
      selectedModel={selectedModel}
      onSelectModel={handleSelectModel}
      depth={depth}
      onSelectDepth={handleSelectDepth}
      viewMode={viewMode}
      onSelectViewMode={handleSelectViewMode}
      onRefreshHealth={fetchHealth}
      onBackHome={stream.reset}
      onSwitchArticle={handleSwitchArticle}
      onSelectRelated={handleSelectRelated}
      onNewTopic={handleSubmitTopic}
      onRetry={handleRetry}
      theme={theme}
      onToggleTheme={toggleTheme}
    />
  );
}
export default App;
