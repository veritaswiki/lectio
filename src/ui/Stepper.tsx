import { Minus, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { clamp } from './Formatters.ts';

export interface StepperProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  format?: (value: number) => string;
  disabled?: boolean;
}

export function Stepper({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format,
  disabled = false,
}: StepperProps) {
  const [tick, setTick] = useState<{ dir: 'up' | 'down'; seq: number } | null>(null);
  const seqRef = useRef(0);

  const move = (direction: -1 | 1) => {
    const next = clamp(Number((value + direction * step).toFixed(3)), min, max);
    if (next !== value) {
      seqRef.current += 1;
      setTick({ dir: direction > 0 ? 'up' : 'down', seq: seqRef.current });
      onChange(next);
    }
  };

  return (
    <span className="stepper" role="group" aria-label={label}>
      <button
        type="button"
        className="stepper-btn"
        aria-label={`降低${label}`}
        disabled={disabled || value <= min}
        onClick={() => move(-1)}
      >
        <Minus size={12} strokeWidth={1.85} aria-hidden="true" />
      </button>
      <span
        key={tick ? `${tick.dir}-${tick.seq}` : 'init'}
        className={`stepper-val mono${tick ? ` is-tick-${tick.dir}` : ''}`}
        aria-live="polite"
      >
        {format ? format(value) : value}
      </span>
      <button
        type="button"
        className="stepper-btn"
        aria-label={`提高${label}`}
        disabled={disabled || value >= max}
        onClick={() => move(1)}
      >
        <Plus size={12} strokeWidth={1.85} aria-hidden="true" />
      </button>
    </span>
  );
}
