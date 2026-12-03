import { useEffect, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';

export function Button({
  variant = 'default',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'danger' | 'ghost' | 'active' }) {
  const styles: Record<string, string> = {
    default: 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200',
    primary: 'bg-sky-600 hover:bg-sky-500 border-sky-500 text-white',
    danger: 'bg-rose-700 hover:bg-rose-600 border-rose-600 text-white',
    ghost: 'bg-transparent hover:bg-slate-800 border-transparent text-slate-300',
    active: 'bg-sky-900/60 hover:bg-sky-800/60 border-sky-600 text-sky-100',
  };
  return (
    <button
      type="button"
      className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${styles[variant]} ${className}`}
      {...props}
    />
  );
}

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500 disabled:opacity-50 ${className}`}
      {...props}
    />
  );
}

export function Select({ className = '', children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={`rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-xs text-slate-100 outline-none focus:border-sky-500 ${className}`}
      {...props}
    >
      {children}
    </select>
  );
}

export function Check({ label, checked, onChange, title }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <label className="inline-flex cursor-pointer select-none items-center gap-1.5 text-xs text-slate-300" title={title}>
      <input type="checkbox" className="accent-sky-500" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1 text-[11px] uppercase tracking-wide text-slate-400" title={hint}>
      {label}
      <div className="normal-case tracking-normal">{children}</div>
    </label>
  );
}

export function Modal({ title, onClose, children, width = 'max-w-3xl' }: { title: string; onClose: () => void; children: ReactNode; width?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/60 p-6" onMouseDown={onClose}>
      <div className={`w-full ${width} rounded-lg border border-slate-700 bg-slate-900 shadow-2xl`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
          <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
          <button className="text-slate-400 hover:text-slate-100" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

export function CopyBlock({ text, label }: { text: string; label?: string }) {
  return (
    <div className="relative">
      {label && <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>}
      <pre className="max-h-72 overflow-auto rounded border border-slate-800 bg-slate-950 p-3 pr-16 font-mono text-[11px] leading-relaxed text-emerald-200">{text}</pre>
      <Button className="absolute right-2 top-7" onClick={() => void navigator.clipboard.writeText(text)}>
        Copy
      </Button>
    </div>
  );
}

export function Stat({ label, value, tone = 'normal', title }: { label: string; value: ReactNode; tone?: 'normal' | 'warn' | 'bad' | 'good'; title?: string }) {
  const tones = { normal: 'text-slate-100', warn: 'text-amber-300', bad: 'text-rose-400', good: 'text-emerald-300' };
  return (
    <div className="flex items-baseline gap-1.5 whitespace-nowrap" title={title}>
      <span className="text-[10px] uppercase tracking-wide text-slate-500">{label}</span>
      <span className={`font-mono text-xs tabular-nums ${tones[tone]}`}>{value}</span>
    </div>
  );
}
