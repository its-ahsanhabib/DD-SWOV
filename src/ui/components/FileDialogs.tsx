import { useState } from 'react';
import { useApp } from '../store/appStore';
import { transport } from '../transport';
import { chooseFile, fileToBase64 } from '../lib/files';
import { fmtBytes } from '../lib/format';
import { Button, Check, Field, Input, Modal } from './ui';

const SPEEDS: [number, string][] = [
  [0.25, '0.25×'],
  [1, '1×'],
  [4, '4×'],
  [0, 'Instant'],
];

export function ElfDialog({ onClose }: { onClose: () => void }) {
  const elfPath = useApp((s) => s.elfPath);
  const elfWatch = useApp((s) => s.elfWatch);
  const elf = useApp((s) => s.elf);
  const elfError = useApp((s) => s.elfError);
  const set = useApp((s) => s.set);
  const [busy, setBusy] = useState(false);

  const loadPath = (p: string) => {
    if (!p.trim()) return;
    set({ elfPath: p, elfError: null });
    transport.send({ cmd: 'loadElf', path: p.trim(), watch: elfWatch });
  };

  const browse = async () => {
    const p = await transport.pickFile({ title: 'Select firmware ELF', filters: [{ name: 'ELF', extensions: ['elf', 'axf', 'out'] }, { name: 'All files', extensions: ['*'] }] });
    if (p) loadPath(p);
  };

  const upload = async () => {
    const f = await chooseFile('.elf,.axf,.out');
    if (!f) return;
    setBusy(true);
    set({ elfError: null });
    transport.send({ cmd: 'loadElf', data: await fileToBase64(f), name: f.name });
    setBusy(false);
  };

  return (
    <Modal title="Firmware ELF (symbol resolution)" onClose={onClose} width="max-w-2xl">
      <div className="flex flex-col gap-3">
        <p className="text-xs text-slate-400">
          The ELF symbol table is parsed by the engine (pure TypeScript, no toolchain needed) to resolve PC samples, data-trace PCs and IRQ handler
          names from the vector table.
        </p>
        <Field label="Path on the engine host">
          <div className="flex gap-2">
            <Input className="flex-1 font-mono" value={elfPath} placeholder="/path/to/build/firmware.elf" onChange={(e) => set({ elfPath: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && loadPath(elfPath)} />
            {transport.nativeFiles && <Button onClick={() => void browse()}>Browse…</Button>}
            <Button variant="primary" onClick={() => loadPath(elfPath)}>
              Load
            </Button>
          </div>
        </Field>
        <Check label="Watch file and reload on rebuild" checked={elfWatch} onChange={(v) => set({ elfWatch: v })} />
        {!transport.nativeFiles && (
          <div className="flex items-center gap-2 text-xs text-slate-400">
            or <Button onClick={() => void upload()} disabled={busy}>Upload a file…</Button>
            <span className="text-[11px] text-slate-500">(uploads are not watched for changes)</span>
          </div>
        )}
        {elfError && <div className="rounded border border-rose-900 bg-rose-950/50 px-2 py-1 text-xs text-rose-300">{elfError}</div>}
        {elf && (
          <div className="rounded border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-slate-300">
            <div>
              <span className="text-emerald-300">{elf.name}</span> loaded {new Date(elf.loadedAt).toLocaleTimeString()}
              {elf.watching ? ' · watching' : ''}
            </div>
            <div>
              {elf.functions.toLocaleString()} functions · {elf.objects.toLocaleString()} objects · {Object.keys(elf.vectors).length} vector entries
            </div>
            {elf.path && <div className="truncate text-slate-500">{elf.path}</div>}
            <Button className="mt-2" variant="ghost" onClick={() => transport.send({ cmd: 'unloadElf' })}>
              Unload
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function ReplayDialog({ onClose }: { onClose: () => void }) {
  const replay = useApp((s) => s.replay);
  const [path, setPath] = useState('');
  const [speed, setSpeed] = useState(1);
  const [busy, setBusy] = useState(false);

  const openPath = (p: string) => {
    if (!p.trim()) return;
    transport.send({ cmd: 'openReplay', path: p.trim(), speed });
  };

  const browse = async () => {
    const p = await transport.pickFile({ title: 'Open SWO capture', filters: [{ name: 'SWO capture', extensions: ['swo', 'bin', 'raw'] }, { name: 'All files', extensions: ['*'] }] });
    if (p) {
      setPath(p);
      openPath(p);
    }
  };

  const upload = async () => {
    const f = await chooseFile('.swo,.bin,.raw');
    if (!f) return;
    setBusy(true);
    transport.send({ cmd: 'openReplay', data: await fileToBase64(f), name: f.name, speed });
    setBusy(false);
  };

  const changeSpeed = (s: number) => {
    setSpeed(s);
    if (replay) transport.send({ cmd: 'replay', action: replay.playing ? 'play' : 'pause', speed: s });
  };

  const pct = replay ? (100 * replay.position) / Math.max(1, replay.size) : 0;

  return (
    <Modal title="Offline replay (.swo)" onClose={onClose} width="max-w-2xl">
      <div className="flex flex-col gap-3">
        <p className="text-xs text-slate-400">
          Replays a raw SWO capture through the same decoder as a live connection. Raw captures carry no timing, so 1× pacing uses the configured
          SWO baud (baud/10 bytes per second); ITM timestamps inside the capture still give exact signal timing.
        </p>
        <Field label="Capture file on the engine host">
          <div className="flex gap-2">
            <Input className="flex-1 font-mono" value={path} placeholder="recordings/swo-20260101-120000.swo" onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && openPath(path)} />
            {transport.nativeFiles && <Button onClick={() => void browse()}>Browse…</Button>}
            <Button variant="primary" onClick={() => openPath(path)}>
              Open
            </Button>
          </div>
        </Field>
        {!transport.nativeFiles && (
          <div className="flex items-center gap-2 text-xs text-slate-400">
            or <Button onClick={() => void upload()} disabled={busy}>Upload a capture…</Button>
          </div>
        )}
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-400">Speed</span>
          {SPEEDS.map(([s, label]) => (
            <Button key={label} variant={speed === s ? 'active' : 'default'} onClick={() => changeSpeed(s)}>
              {label}
            </Button>
          ))}
        </div>
        {replay && (
          <div className="rounded border border-slate-800 bg-slate-950 p-3">
            <div className="mb-1 flex justify-between font-mono text-[11px] text-slate-300">
              <span>{replay.name}</span>
              <span>
                {fmtBytes(replay.position)} / {fmtBytes(replay.size)} {replay.done ? '· finished' : replay.playing ? '· playing' : '· paused'}
              </span>
            </div>
            <div className="h-2 rounded bg-slate-800">
              <div className="h-2 rounded bg-violet-500 transition-[width]" style={{ width: `${pct}%` }} />
            </div>
            <div className="mt-2 flex gap-2">
              {replay.playing ? (
                <Button onClick={() => transport.send({ cmd: 'replay', action: 'pause' })}>⏸ Pause</Button>
              ) : (
                <Button variant="primary" onClick={() => transport.send({ cmd: 'replay', action: 'play', speed })}>
                  ▶ Play
                </Button>
              )}
              <Button onClick={() => transport.send({ cmd: 'replay', action: 'restart', speed })}>⟲ Restart</Button>
              <Button variant="danger" onClick={() => transport.send({ cmd: 'replay', action: 'stop' })}>
                ■ Stop
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
