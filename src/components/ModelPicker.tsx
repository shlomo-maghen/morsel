import { FormEvent, useEffect, useRef, useState } from 'react';
import type { AIProvider, ProviderHealth } from '../types';

interface ModelPickerProps {
  provider: AIProvider;
  onSelectProvider: (provider: AIProvider) => void;
  health: ProviderHealth | null;
  selectedModel: string;
  onSelectModel: (model: string) => void;
  openRouterApiKey: string;
  onSaveOpenRouterConfig: (apiKey: string, customModel?: string) => void;
  onRefresh: () => void;
  compact?: boolean;
}

export function ModelPicker({
  provider,
  onSelectProvider,
  health,
  selectedModel,
  onSelectModel,
  openRouterApiKey,
  onSaveOpenRouterConfig,
  onRefresh,
  compact = false,
}: ModelPickerProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [draftKey, setDraftKey] = useState(openRouterApiKey);
  const [draftCustomModel, setDraftCustomModel] = useState('');
  const [showKey, setShowKey] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const keyInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraftKey(openRouterApiKey);
  }, [openRouterApiKey]);

  useEffect(() => {
    if (!menuOpen) return;

    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  // Focus the API key field automatically when opening the menu on OpenRouter without a key
  useEffect(() => {
    if (menuOpen && provider === 'openrouter' && !openRouterApiKey) {
      const id = window.setTimeout(() => keyInputRef.current?.focus(), 40);
      return () => window.clearTimeout(id);
    }
  }, [menuOpen, provider, openRouterApiKey]);

  const providerMatchesHealth = health !== null && health.provider === provider;
  const activeModel =
    selectedModel ||
    (providerMatchesHealth ? health.defaultModel || health.models[0] || '' : '');

  const openRouterModels = providerMatchesHealth && provider === 'openrouter' ? health.models : [];
  const openRouterList =
    provider === 'openrouter' && activeModel && !openRouterModels.includes(activeModel)
      ? [activeModel, ...openRouterModels]
      : openRouterModels;

  const handleToggleMenu = () => {
    setMenuOpen((open) => {
      if (!open) {
        setDraftKey(openRouterApiKey);
        setDraftCustomModel('');
      }
      return !open;
    });
  };

  const handleSaveKey = (e: FormEvent) => {
    e.preventDefault();
    onSaveOpenRouterConfig(draftKey.trim());
  };

  const handleUseCustomModel = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = draftCustomModel.trim();
    if (!cleaned) return;
    onSelectModel(cleaned);
    setDraftCustomModel('');
    setMenuOpen(false);
  };

  const handleClearKey = () => {
    setDraftKey('');
    onSaveOpenRouterConfig('');
  };

  const handlePickModel = (model: string) => {
    onSelectModel(model);
    setMenuOpen(false);
  };

  // Compute unified trigger button status & label
  let dotClass = 'status-dot--loading';
  let pillToneClass = '';
  let triggerLabel = provider === 'ollama' ? 'Checking Ollama…' : 'Checking OpenRouter…';

  if (providerMatchesHealth) {
    if (provider === 'ollama') {
      if (!health.connected) {
        dotClass = 'status-dot--offline';
        pillToneClass = 'model-pill--offline';
        triggerLabel = 'Ollama offline';
      } else if (health.models.length === 0) {
        dotClass = 'status-dot--offline';
        pillToneClass = 'model-pill--offline';
        triggerLabel = 'No Ollama models';
      } else {
        dotClass = 'status-dot--online';
        triggerLabel = activeModel || health.models[0];
      }
    } else {
      if (!health.connected) {
        dotClass = openRouterApiKey ? 'status-dot--offline' : 'status-dot--loading';
        pillToneClass = openRouterApiKey ? 'model-pill--offline' : '';
        triggerLabel = openRouterApiKey ? 'OpenRouter · Key error' : 'OpenRouter · Add key';
      } else {
        dotClass = 'status-dot--online';
        triggerLabel = activeModel || health.defaultModel || 'OpenRouter';
      }
    }
  } else {
    pillToneClass = 'model-pill--muted';
  }

  return (
    <div className="provider-controls" ref={containerRef}>
      <button
        type="button"
        className={`model-pill model-pill--trigger ${pillToneClass} ${
          compact ? 'model-pill--compact' : ''
        } ${menuOpen ? 'model-pill--open' : ''}`}
        onClick={handleToggleMenu}
        aria-expanded={menuOpen}
        aria-haspopup="dialog"
        title={
          provider === 'ollama'
            ? 'Switch AI provider or Ollama model'
            : 'Switch AI provider, OpenRouter API key, or model'
        }
      >
        <span className={`status-dot ${dotClass}`} aria-hidden="true" />
        <span className="model-pill__label">{triggerLabel}</span>
        <span className="model-pill__chevron" aria-hidden="true">
          ▾
        </span>
      </button>

      {menuOpen && (
        <div className="provider-popover" role="dialog" aria-label="AI provider and model">
          <div className="provider-popover__tabs" role="radiogroup" aria-label="AI provider">
            <button
              type="button"
              role="radio"
              aria-checked={provider === 'ollama'}
              className={`provider-popover__tab ${
                provider === 'ollama' ? 'provider-popover__tab--active' : ''
              }`}
              onClick={() => onSelectProvider('ollama')}
            >
              Ollama (Local)
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={provider === 'openrouter'}
              className={`provider-popover__tab ${
                provider === 'openrouter' ? 'provider-popover__tab--active' : ''
              }`}
              onClick={() => onSelectProvider('openrouter')}
            >
              OpenRouter
            </button>
          </div>

          {provider === 'ollama' ? (
            <div className="provider-popover__body">
              {!providerMatchesHealth ? (
                <div className="provider-popover__status">
                  <span className="status-dot status-dot--loading" />
                  <span>Checking local Ollama…</span>
                </div>
              ) : !health.connected ? (
                <div className="provider-popover__empty">
                  <p className="provider-popover__error">
                    Ollama isn&apos;t reachable at <code>{health.baseUrl}</code>.
                  </p>
                  <button type="button" className="ghost-btn" onClick={onRefresh}>
                    Retry connection
                  </button>
                </div>
              ) : health.models.length === 0 ? (
                <div className="provider-popover__empty">
                  <p className="provider-popover__note">
                    Ollama is running, but no models are installed yet. Run{' '}
                    <code>ollama pull gemma4:e2b</code>.
                  </p>
                  <button type="button" className="ghost-btn" onClick={onRefresh}>
                    Refresh models
                  </button>
                </div>
              ) : (
                <div className="provider-model-list" role="listbox" aria-label="Ollama models">
                  {health.models.map((m) => {
                    const isSelected = m === activeModel;
                    return (
                      <button
                        key={m}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`provider-model-item ${
                          isSelected ? 'provider-model-item--active' : ''
                        }`}
                        onClick={() => handlePickModel(m)}
                      >
                        <span className="provider-model-item__name">{m}</span>
                        {isSelected && (
                          <span className="provider-model-item__check" aria-hidden="true">
                            ✓
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="provider-popover__body">
              <form className="provider-popover__form" onSubmit={handleSaveKey}>
                <div className="provider-field">
                  <div className="provider-field__header">
                    <label htmlFor="openrouter-key-input" className="provider-field__label">
                      API key
                    </label>
                    <a
                      href="https://openrouter.ai/keys"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="provider-popover__link"
                    >
                      Get key ↗
                    </a>
                  </div>
                  <div className="provider-field__input-row">
                    <input
                      id="openrouter-key-input"
                      ref={keyInputRef}
                      type={showKey ? 'text' : 'password'}
                      className="provider-field__input"
                      value={draftKey}
                      onChange={(e) => setDraftKey(e.target.value)}
                      placeholder="sk-or-v1-..."
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      className="provider-field__toggle"
                      onClick={() => setShowKey((s) => !s)}
                    >
                      {showKey ? 'Hide' : 'Show'}
                    </button>
                  </div>
                </div>

                {providerMatchesHealth && !health.connected && health.error && openRouterApiKey && (
                  <p className="provider-popover__error" role="alert">
                    {health.error}
                  </p>
                )}

                <div className="provider-popover__key-actions">
                  <span className="provider-popover__note">Saved locally in browser</span>
                  <div className="provider-popover__actions">
                    {openRouterApiKey && (
                      <button type="button" className="ghost-btn" onClick={handleClearKey}>
                        Clear
                      </button>
                    )}
                    <button
                      type="submit"
                      className="primary-btn provider-popover__save"
                      disabled={draftKey.trim() === openRouterApiKey.trim()}
                    >
                      Save
                    </button>
                  </div>
                </div>
              </form>

              {providerMatchesHealth && health.connected && (
                <>
                  <div className="provider-popover__divider" />
                  <div className="provider-field__label">Model</div>
                  <div
                    className="provider-model-list"
                    role="listbox"
                    aria-label="OpenRouter models"
                  >
                    {openRouterList.map((m) => {
                      const isSelected = m === activeModel;
                      return (
                        <button
                          key={m}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`provider-model-item ${
                            isSelected ? 'provider-model-item--active' : ''
                          }`}
                          onClick={() => handlePickModel(m)}
                        >
                          <span className="provider-model-item__name">{m}</span>
                          {isSelected && (
                            <span className="provider-model-item__check" aria-hidden="true">
                              ✓
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  <form className="provider-custom-model" onSubmit={handleUseCustomModel}>
                    <input
                      type="text"
                      className="provider-field__input"
                      value={draftCustomModel}
                      onChange={(e) => setDraftCustomModel(e.target.value)}
                      placeholder="Custom model ID (e.g. openai/gpt-4.1-mini)"
                      aria-label="Custom OpenRouter model ID"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      type="submit"
                      className="provider-field__toggle"
                      disabled={!draftCustomModel.trim()}
                    >
                      Use
                    </button>
                  </form>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
