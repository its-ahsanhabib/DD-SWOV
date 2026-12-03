import { useEffect, useState } from 'react';
import { Button, Input } from './ui';

const UNITS = [
  { label: 'Hz', mul: 1 },
  { label: 'kHz', mul: 1e3 },
  { label: 'MHz', mul: 1e6 },
] as const;

/** Largest unit in which the frequency is still at least 1 (16 000 000 → MHz). */
function bestUnit(hz: number): number {
  for (let i = UNITS.length - 1; i > 0; i--) if (hz >= UNITS[i].mul) return i;
  return 0;
}

function show(hz: number, unit: number): string {
  return String(+(hz / UNITS[unit].mul).toPrecision(9));
}

/**
 * Number field plus Hz / kHz / MHz buttons. The number is read in the selected
 * unit: type 16 and press MHz to get 16 000 000 Hz. Commits on Enter, on blur
 * and on a unit click.
 */
export function FrequencyInput({ valueHz, onChange }: { valueHz: number; onChange: (hz: number) => void }) {
  const [unit, setUnit] = useState(() => bestUnit(valueHz));
  const [text, setText] = useState(() => show(valueHz, unit));

  // Follow outside changes (profiles, command generator) without fighting the user's unit.
  useEffect(() => {
    const typed = Number(text) * UNITS[unit].mul;
    if (typed === valueHz) return;
    const u = bestUnit(valueHz);
    setUnit(u);
    setText(show(valueHz, u));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valueHz]);

  const n = Number(text);
  const valid = text.trim() !== '' && Number.isFinite(n) && n > 0;

  const commit = (u: number) => {
    if (!valid) return;
    const hz = Math.round(n * UNITS[u].mul);
    if (hz > 0 && hz !== valueHz) onChange(hz);
  };

  return (
    <div className="flex items-center gap-1">
      <Input
        type="number"
        min={0}
        step="any"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => commit(unit)}
        onKeyDown={(e) => e.key === 'Enter' && commit(unit)}
        className={`w-full min-w-0 flex-1 ${valid ? '' : 'border-rose-600'}`}
        aria-label="Frequency"
      />
      {UNITS.map((u, i) => (
        <Button
          key={u.label}
          variant={i === unit ? 'active' : 'default'}
          onClick={() => {
            setUnit(i);
            commit(i);
          }}
          title={`Read the number as ${u.label}`}
        >
          {u.label}
        </Button>
      ))}
    </div>
  );
}
