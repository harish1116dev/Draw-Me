import { EFFORT_LABELS, type Effort } from '../engine';

/** What to make: a drawing at one of the efforts, or just the photo with its background removed. */
export type Mode = Effort | 'removebg';

const MODE_LABELS: Record<Mode, { name: string; hint: string }> = {
  ...EFFORT_LABELS,
  removebg: { name: 'Remove BG', hint: 'Transparent PNG · full size' },
};

interface ChoiceProps<T extends string> {
  label: string;
  value: T;
  options: Record<T, { name: string; hint: string }>;
  onChange: (v: T) => void;
}

export function Choice<T extends string>({ label, value, options, onChange }: ChoiceProps<T>) {
  return (
    <fieldset className="choice">
      <legend>{label}</legend>
      <div className="chips">
        {(Object.keys(options) as T[]).map((k) => (
          <button
            key={k}
            type="button"
            className={k === value ? 'chip active' : 'chip'}
            onClick={() => onChange(k)}
            aria-pressed={k === value}
          >
            <strong>{options[k].name}</strong>
            <small>{options[k].hint}</small>
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export const ModeChoice = (p: { value: Mode; onChange: (v: Mode) => void }) => (
  <Choice label="What should I make?" options={MODE_LABELS} {...p} />
);
