import { useApp } from '../store/appStore';
import { transport } from '../transport';
import { fmtBytes } from '../lib/format';
import { Button, Check, Input } from './ui';

const STATE_STYLE: Record<string, { dot: string; label: string }> = {
  idle: { dot: 'bg-slate-500', label: 'Disconnected' },
  connecting: { dot: 'bg-amber-400 animate-pulse', label: 'Connecting' },
  reconnecting: { dot: 'bg-amber-500 animate-pulse', label: 'Reconnecting' },
  connected: { dot: 'bg-emerald-400', label: 'Connected' },
  replaying: { dot: 'bg-violet-400 animate-pulse', label: 'Replaying' },
  error: { dot: 'bg-rose-500', label: 'Error' },
};

export function ConnectionBar() {
  const host = useApp((s) => s.host);
  const port = useApp((s) => s.port);
  const autoReconnect = useApp((s) => s.autoReconnect);
  const status = useApp((s) => s.status);
  const linkUp = useApp((s) => s.linkUp);
  const recording = useApp((s) => s.recording);
  const elf = useApp((s) => s.elf);
  const replay = useApp((s) => s.replay);
  const set = useApp((s) => s.set);

  const tcpActive = status.source === 'tcp' && status.state !== 'idle' && status.state !== 'error';
  const st = STATE_STYLE[status.state] ?? STATE_STYLE.idle;

  const toggleConnect = () => {
    if (tcpActive) transport.send({ cmd: 'disconnect' });
    else transport.send({ cmd: 'connect', host, port });
  };

  const toggleRecord = async () => {
    if (recording.active) {
      transport.send({ cmd: 'stopRecording' });
      return;
    }
    let path: string | undefined;
    if (transport.nativeFiles) {
      const p = await transport.pickFile({ title: 'Record raw SWO to…', save: true, defaultPath: 'capture.swo', filters: [{ name: 'SWO capture', extensions: ['swo'] }] });
      if (!p) return;
      path = p;
    }
    transport.send({ cmd: 'startRecording', path });
  };

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900/80 px-3 py-2">
      <div className="mr-1 flex items-center gap-2">
        <span className="text-sm font-bold tracking-tight text-sky-300">SWO</span>
        <span className="hidden text-xs text-slate-500 lg:inline">Viewer</span>
      </div>

      {!linkUp && (
        <span className="rounded bg-rose-900/60 px-2 py-0.5 text-[11px] text-rose-200" title="Start the bridge with: npm run dev:server">
          Bridge offline (ws :8787)
        </span>
      )}

      <div className="flex items-center gap-1.5 rounded border border-slate-800 bg-slate-950/60 px-2 py-1" title={status.message}>
        <span className={`h-2.5 w-2.5 rounded-full ${st.dot}`} />
        <span className="text-xs text-slate-300">{st.label}</span>
        {status.attempt && status.state === 'reconnecting' ? <span className="text-[10px] text-slate-500">#{status.attempt}</span> : null}
      </div>

      <Input className="w-32" value={host} onChange={(e) => set({ host: e.target.value })} placeholder="host" disabled={tcpActive} aria-label="Host" />
      <Input
        className="w-20"
        type="number"
        value={port}
        onChange={(e) => set({ port: Number(e.target.value) })}
        disabled={tcpActive}
        aria-label="Port"
        title="OpenOCD default 3443, ST-LINK_gdbserver SWO port 61235"
      />
      <Button variant={tcpActive ? 'danger' : 'primary'} onClick={toggleConnect} disabled={!linkUp}>
        {tcpActive ? 'Disconnect' : 'Connect'}
      </Button>
      <Check label="Auto-reconnect" checked={autoReconnect} onChange={(v) => set({ autoReconnect: v })} />

      <div className="mx-1 h-5 w-px bg-slate-800" />

      <Button variant={recording.active ? 'danger' : 'default'} onClick={() => void toggleRecord()} disabled={!linkUp} title={recording.path}>
        <span className={`inline-block h-2 w-2 rounded-full ${recording.active ? 'animate-pulse bg-white' : 'bg-rose-500'}`} />
        {recording.active ? `Stop (${fmtBytes(recording.bytes)})` : 'Record'}
      </Button>
      <Button variant={replay ? 'active' : 'default'} onClick={() => set({ modal: 'replay' })} disabled={!linkUp}>
        ⏵ Replay{replay ? ` · ${Math.round((100 * replay.position) / Math.max(1, replay.size))}%` : ''}
      </Button>
      <Button variant={elf ? 'active' : 'default'} onClick={() => set({ modal: 'elf' })} disabled={!linkUp} title={elf?.path}>
        ELF{elf ? `: ${elf.name}` : '…'}
      </Button>

      <div className="ml-auto flex items-center gap-2">
        <Button onClick={() => set({ modal: 'profiles' })}>Profiles</Button>
        <Button onClick={() => set({ modal: 'commands' })}>Command generator</Button>
        <span className="text-[10px] text-slate-600">{transport.kind === 'electron' ? 'desktop · IPC' : 'browser · WebSocket'}</span>
      </div>

      {status.message && (status.state === 'error' || status.state === 'reconnecting') && (
        <div className="w-full truncate text-[11px] text-amber-300/80">{status.message}</div>
      )}
    </div>
  );
}
