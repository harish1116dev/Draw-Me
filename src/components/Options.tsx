import { EFFORT_LABELS, type Effort } from '../engine';

interface ChoiceProps<T extends string> {
  label: string;
  value: T;
  options: Record<T, { name: string; hint: string }>;
  onChange: (v: T) => void;
}

export function Choice<T extends string>({ label, value, options, onChange }: ChoiceProps<T>) {
  return (
    <fieldset className="choice">
      {/* The page shows a step title above the choices; the legend stays for screen readers. */}
      <legend className="sr-only">{label}</legend>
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

export const EffortChoice = (p: { value: Effort; onChange: (v: Effort) => void }) => (
  <Choice label="How detailed?" options={EFFORT_LABELS} {...p} />
);
