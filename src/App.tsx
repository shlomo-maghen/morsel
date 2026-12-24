import { useCallback, useEffect, useRef, useState } from 'react';
import { HomeView } from './components/HomeView';
import { MorselFeed } from './components/MorselFeed';
import { useMorselStream } from './hooks/useMorselStream';
import type { AIProvider, LessonDepth, ProviderHealth } from './types';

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

function isLocalBrowserHost(): boolean {
  const host = window.location.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function getInitialProvider(): AIProvider {
  const stored = localStorage.getItem('morsel-provider');
  if (stored === 'ollama' || stored === 'openrouter') return stored;
  return isLocalBrowserHost() ? 'ollama' : 'openrouter';
}

function getStoredModel(provider: AIProvider): string {
  const key = provider === 'openrouter' ? 'morsel-model-openrouter' : 'morsel-model-ollama';
  const stored = localStorage.getItem(key);
  if (stored) return stored;
  if (provider === 'ollama') {
    return localStorage.getItem('morsel-model') || '';
  }
  return '';
}

function saveStoredModel(provider: AIProvider, model: string): void {
  const key = provider === 'openrouter' ? 'morsel-model-openrouter' : 'morsel-model-ollama';
  if (model) {
    localStorage.setItem(key, model);
  }
}

export function App() {
  const [provider, setProvider] = useState<AIProvider>(getInitialProvider);
  const [openRouterApiKey, setOpenRouterApiKey] = useState<string>(
    () => localStorage.getItem('morsel-openrouter-key') || '',
  );
  const [health, setHealth] = useState<ProviderHealth | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>(() =>
    getStoredModel(getInitialProvider()),
  );
  const [depth, setDepth] = useState<LessonDepth>(getInitialDepth);
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);

  const healthReqIdRef = useRef(0);
  const stream = useMorselStream();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('morsel-theme', theme);
  }, [theme]);

  const fetchHealth = useCallback(
    async (targetProvider: AIProvider = provider, targetApiKey: string = openRouterApiKey) => {
      const reqId = ++healthReqIdRef.current;
      setHealth(null);

      try {
        const res = await fetch('/api/health', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: targetProvider,
            apiKey: targetProvider === 'openrouter' ? targetApiKey || undefined : undefined,
          }),
        });
        const data = (await res.json()) as ProviderHealth;
        if (healthReqIdRef.current !== reqId) return;

        setHealth(data);

        setSelectedModel((current) => {
          if (targetProvider === 'openrouter') {
            if (current && (targetApiKey.trim() || data.models.includes(current))) {
              return current;
            }
          } else if (current && data.models.includes(current)) {
            return current;
          }
          const next = data.defaultModel ?? data.models[0] ?? '';
          if (next) saveStoredModel(targetProvider, next);
          return next;
        });
      } catch {
        if (healthReqIdRef.current !== reqId) return;
        setHealth({
          connected: false,
          provider: targetProvider,
          baseUrl: targetProvider === 'ollama' ? 'http://127.0.0.1:11434' : undefined,
          models: [],
          defaultModel: null,
          error: 'Could not reach the Morsel server.',
        });
      }
    },
    [openRouterApiKey, provider],
  );

  useEffect(() => {
    void fetchHealth(provider, openRouterApiKey);
  }, [fetchHealth, openRouterApiKey, provider]);

  // Preload the selected local Ollama model into VRAM in the background
  useEffect(() => {
    if (provider !== 'ollama' || health?.provider !== 'ollama' || !health.connected) return;
    const modelToWarm = selectedModel || health.defaultModel;
    if (!modelToWarm) return;

    void fetch('/api/warmup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'ollama', model: modelToWarm }),
    }).catch(() => {
      // Best-effort warmup
    });
  }, [health, provider, selectedModel]);

  const handleSelectProvider = (nextProvider: AIProvider) => {
    if (nextProvider === provider) return;
    setProvider(nextProvider);
    localStorage.setItem('morsel-provider', nextProvider);
    setSelectedModel(getStoredModel(nextProvider));
  };

  const handleSaveOpenRouterConfig = (nextKey: string, customModel?: string) => {
    setOpenRouterApiKey(nextKey);
    if (nextKey) {
      localStorage.setItem('morsel-openrouter-key', nextKey);
    } else {
      localStorage.removeItem('morsel-openrouter-key');
    }

    if (customModel) {
      setSelectedModel(customModel);
      saveStoredModel('openrouter', customModel);
    }

    if (provider !== 'openrouter') {
      setProvider('openrouter');
      localStorage.setItem('morsel-provider', 'openrouter');
    }
  };

  const handleSelectModel = (model: string) => {
    setSelectedModel(model);
    saveStoredModel(provider, model);

    // If currently reading a topic, regenerate with the newly selected model
    if (stream.phase !== 'idle' && (stream.article?.pageid || stream.topic)) {
      stream.startLearning({
        topic: stream.topic,
        provider,
        model,
        apiKey: openRouterApiKey,
        pageId: stream.article?.pageid,
        depth,
      });
    }
  };

  const handleSelectDepth = (nextDepth: LessonDepth) => {
    if (nextDepth === depth) return;
    setDepth(nextDepth);
    localStorage.setItem('morsel-depth', nextDepth);

    // If currently reading a topic, regenerate at the newly selected depth
    if (stream.phase !== 'idle' && (stream.article?.pageid || stream.topic)) {
      stream.startLearning({
        topic: stream.topic,
        provider,
        model: selectedModel || undefined,
        apiKey: openRouterApiKey,
        pageId: stream.article?.pageid,
        depth: nextDepth,
      });
    }
  };

  const handleSubmitTopic = (topic: string) => {
    stream.startLearning({
      topic,
      provider,
      model: selectedModel || undefined,
      apiKey: openRouterApiKey,
      depth,
    });
  };

  const handleSwitchArticle = (pageId: number) => {
    stream.startLearning({
      topic: stream.topic,
      provider,
      model: selectedModel || undefined,
      apiKey: openRouterApiKey,
      pageId,
      depth,
    });
  };

  const handleSelectRelated = (title: string, pageId: number) => {
    stream.startLearning({
      topic: title,
      provider,
      model: selectedModel || undefined,
      apiKey: openRouterApiKey,
      pageId,
      depth,
    });
  };

  const handleRetry = () => {
    void fetchHealth(provider, openRouterApiKey);
    stream.startLearning({
      topic: stream.topic,
      provider,
      model: selectedModel || undefined,
      apiKey: openRouterApiKey,
      pageId: stream.article?.pageid,
      depth,
    });
  };

  const handleRefreshHealth = useCallback(() => {
    void fetchHealth(provider, openRouterApiKey);
  }, [fetchHealth, openRouterApiKey, provider]);

  const toggleTheme = () => setTheme((t) => (t === 'light' ? 'dark' : 'light'));

  if (stream.phase === 'idle') {
    return (
      <HomeView
        provider={provider}
        onSelectProvider={handleSelectProvider}
        health={health}
        selectedModel={selectedModel}
        onSelectModel={handleSelectModel}
        openRouterApiKey={openRouterApiKey}
        onSaveOpenRouterConfig={handleSaveOpenRouterConfig}
        depth={depth}
        onSelectDepth={handleSelectDepth}
        onRefreshHealth={handleRefreshHealth}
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
      provider={provider}
      onSelectProvider={handleSelectProvider}
      health={health}
      selectedModel={selectedModel}
      onSelectModel={handleSelectModel}
      openRouterApiKey={openRouterApiKey}
      onSaveOpenRouterConfig={handleSaveOpenRouterConfig}
      depth={depth}
      onSelectDepth={handleSelectDepth}
      onRefreshHealth={handleRefreshHealth}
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
