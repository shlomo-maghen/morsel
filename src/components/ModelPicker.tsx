import type { OllamaHealth } from '../types';

interface ModelPickerProps {
  health: OllamaHealth | null;
  selectedModel: string;
  onSelectModel: (model: string) => void;
  onRefresh: () => void;
  compact?: boolean;
}

export function ModelPicker({
  health,
  selectedModel,
  onSelectModel,
  onRefresh,
  compact = false,
}: ModelPickerProps) {
  if (!health) {
    return (
      <div className="model-pill model-pill--muted" aria-live="polite">
        <span className="status-dot status-dot--loading" />
        <span>Checking Ollama…</span>
      </div>
    );
  }

  if (!health.connected) {
    return (
      <button
        type="button"
        className="model-pill model-pill--offline"
        onClick={onRefresh}
        title="Ollama is not reachable. Click to retry."
      >
        <span className="status-dot status-dot--offline" />
        <span>Ollama offline · Retry</span>
      </button>
    );
  }

  if (health.models.length === 0) {
    return (
      <button type="button" className="model-pill model-pill--offline" onClick={onRefresh}>
        <span className="status-dot status-dot--offline" />
        <span>No models found</span>
      </button>
    );
  }

  return (
    <label className={`model-pill ${compact ? 'model-pill--compact' : ''}`} title="Local Ollama model">
      <span className="status-dot status-dot--online" aria-hidden="true" />
      <select
        className="model-select"
        aria-label="Local LLM model"
        value={selectedModel || health.defaultModel || health.models[0]}
        onChange={(e) => onSelectModel(e.target.value)}
      >
        {health.models.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
    </label>
  );
}
