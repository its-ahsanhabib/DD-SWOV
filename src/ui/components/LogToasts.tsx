import { useEffect } from 'react';
import { useApp } from '../store/appStore';

const TONE = {
  info: 'border-sky-800 bg-sky-950/90 text-sky-100',
  warn: 'border-amber-800 bg-amber-950/90 text-amber-100',
  error: 'border-rose-800 bg-rose-950/90 text-rose-100',
};

/** Engine log messages as auto-dismissing toasts (errors stay until dismissed). */
export function LogToasts() {
  const logs = useApp((s) => s.logs);
  const dismiss = useApp((s) => s.dismissLog);
  const recent = logs.slice(-4);

  useEffect(() => {
    const timers = recent.filter((l) => l.level !== 'error').map((l) => setTimeout(() => dismiss(l.id), 6000 - Math.min(5000, Date.now() - l.time)));
    return () => timers.forEach(clearTimeout);
  }, [recent, dismiss]);

  return (
    <div className="pointer-events-none fixed bottom-3 right-3 z-40 flex w-96 flex-col gap-2">
      {recent.map((l) => (
        <div key={l.id} className={`pointer-events-auto flex items-start gap-2 rounded border px-3 py-2 text-xs shadow-lg ${TONE[l.level]}`}>
          <span className="flex-1 break-words">{l.message}</span>
          <button className="opacity-60 hover:opacity-100" onClick={() => dismiss(l.id)}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
