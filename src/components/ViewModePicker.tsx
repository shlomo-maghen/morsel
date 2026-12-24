import type { ViewMode } from '../types';

export const VIEW_MODE_OPTIONS: Array<{
  value: ViewMode;
  label: string;
  hint: string;
}> = [
  { value: 'feed', label: 'Feed', hint: 'One sentence per screen' },
  { value: 'tree', label: 'Tree', hint: 'All sentences with branching questions' },
];

interface ViewModePickerProps {
  value: ViewMode;
  onChange: (mode: ViewMode) => void;
  compact?: boolean;
}

export function ViewModePicker({ value, onChange, compact = false }: ViewModePickerProps) {
  return (
    <div
      className={`mode-picker ${compact ? 'mode-picker--compact' : ''}`}
      role="radiogroup"
      aria-label="Reading mode"
    >
      {VIEW_MODE_OPTIONS.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            className={`mode-option ${active ? 'mode-option--active' : ''}`}
            onClick={() => onChange(opt.value)}
            title={opt.hint}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
