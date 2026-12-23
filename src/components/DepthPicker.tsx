import type { LessonDepth } from '../types';

export const DEPTH_OPTIONS: Array<{
  value: LessonDepth;
  label: string;
  hint: string;
}> = [
  { value: 'quick', label: 'Quick', hint: '6–8 morsels · Core overview' },
  { value: 'medium', label: 'Medium', hint: '12–16 morsels · Balanced lesson' },
  { value: 'deep', label: 'Deep', hint: '22–28 morsels · Thorough dive' },
];

interface DepthPickerProps {
  value: LessonDepth;
  onChange: (depth: LessonDepth) => void;
  compact?: boolean;
}

export function DepthPicker({ value, onChange, compact = false }: DepthPickerProps) {
  return (
    <div
      className={`depth-picker ${compact ? 'depth-picker--compact' : ''}`}
      role="radiogroup"
      aria-label="Lesson depth"
    >
      {DEPTH_OPTIONS.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            className={`depth-option ${active ? 'depth-option--active' : ''}`}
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
