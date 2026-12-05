import { useEffect, useState } from 'react';

/**
 * Campo numerico che conferma il valore con Invio o all'uscita dal campo
 * (non a ogni tasto: ogni conferma è uno stato della cronologia).
 */
export function NumberField({
  value,
  onCommit,
  step = 1,
  min,
  max,
  decimals = 3,
  ariaLabel,
}: {
  value: number;
  onCommit: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  decimals?: number;
  ariaLabel?: string;
}) {
  const fmt = (v: number) => (Number.isFinite(v) ? String(Math.round(v * 10 ** decimals) / 10 ** decimals) : '');
  const [text, setText] = useState(fmt(value));
  useEffect(() => setText(fmt(value)), [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = () => {
    const v = Number(text.replace(',', '.'));
    if (!Number.isFinite(v) || (min !== undefined && v < min) || (max !== undefined && v > max)) {
      setText(fmt(value));
      return;
    }
    if (v !== value) onCommit(v);
  };
  return (
    <input
      className="num"
      type="number"
      step={step}
      min={min}
      max={max}
      value={text}
      aria-label={ariaLabel}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setText(fmt(value));
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}
