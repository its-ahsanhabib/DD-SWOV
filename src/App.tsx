import { useEffect } from 'react';
import { transport } from './ui/transport';
import { engineConfigFrom, useApp, type Tab } from './ui/store/appStore';
import { data } from './ui/store/dataStore';
import type { EngineEvent } from './core/protocol';
import { ConnectionBar } from './ui/components/ConnectionBar';
import { HealthBar } from './ui/components/HealthBar';
import { Console } from './ui/components/Console';
import { Plotter } from './ui/components/Plotter';
import { DWTProfiler } from './ui/components/DWTProfiler';
import { RawHex } from './ui/components/RawHex';
import { Settings } from './ui/components/Settings';
import { CommandGenerator } from './ui/components/CommandGenerator';
import { ElfDialog, ReplayDialog } from './ui/components/FileDialogs';
import { ProfilesDialog } from './ui/components/ProfilesDialog';
import { LogToasts } from './ui/components/LogToasts';

const TABS: [Tab, string][] = [
  ['console', 'Console'],
  ['plot', 'Plotter'],
  ['profiler', 'DWT Profiler'],
  ['hex', 'Raw Hex'],
  ['settings', 'Settings'],
];

const HEALTH_UI_MS = 250;
let lastHealthUpdate = 0;

function handleEvent(e: EngineEvent): void {
  const app = useApp.getState();
  switch (e.kind) {
    case 'batch': {
      data.ingest(e.batch);
      // Health goes through React state, so throttle it to a few updates per second.
      const now = performance.now();
      if (now - lastHealthUpdate > HEALTH_UI_MS) {
        lastHealthUpdate = now;
        app.set({ health: e.batch.health });
      }
      break;
    }
    case 'status':
      // The stream stopped or changed: write out any overflow / sync-loss summary still being collected.
      if (e.state !== 'connected') data.flushMarkers(Date.now(), true);
      app.set({ status: e });
      break;
    case 'config':
      app.set({ engineConfig: e.config });
      break;
    case 'profile':
      app.set({ profile: e.profile });
      break;
    case 'elf':
      app.set({ elf: e.elf, elfError: e.error ?? null });
      if (e.error) app.pushLog('error', e.error);
      break;
    case 'recording':
      app.set({ recording: e.state });
      break;
    case 'replay':
      app.set({ replay: e.state });
      break;
    case 'log':
      app.pushLog(e.level, e.message);
      break;
  }
}

/** Push engine-relevant settings to the engine whenever they change (and on (re)connect). */
function useEngineSync(): void {
  useEffect(() => {
    let prev = '';
    const push = (force = false) => {
      const cfg = engineConfigFrom(useApp.getState());
      const key = JSON.stringify(cfg);
      if (!force && key === prev) return;
      prev = key;
      transport.send({ cmd: 'setConfig', config: cfg });
    };
    const offEvent = transport.onEvent(handleEvent);
    const offLink = transport.onLinkChange((up) => {
      useApp.getState().set({ linkUp: up });
      if (up) {
        push(true);
        transport.send({ cmd: 'hello' });
      }
    });
    const unsub = useApp.subscribe(() => push());
    return () => {
      offEvent();
      offLink();
      unsub();
    };
  }, []);
}

export function App() {
  useEngineSync();
  const tab = useApp((s) => s.tab);
  const modal = useApp((s) => s.modal);
  const set = useApp((s) => s.set);
  const close = () => set({ modal: null });

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <ConnectionBar />
      <HealthBar />
      <nav className="flex gap-1 border-b border-slate-800 bg-slate-900/40 px-2 pt-1">
        {TABS.map(([k, label]) => (
          <button
            key={k}
            onClick={() => set({ tab: k })}
            className={`rounded-t border-x border-t px-3 py-1 text-xs ${tab === k ? 'border-slate-700 bg-slate-950 text-slate-100' : 'border-transparent text-slate-400 hover:text-slate-200'}`}
          >
            {label}
          </button>
        ))}
      </nav>
      <main className="min-h-0 flex-1">
        {/* Data views stay mounted (hidden) so switching tabs is instant and keeps scroll / zoom state. */}
        <div className={tab === 'console' ? 'h-full' : 'hidden'}>
          <Console />
        </div>
        <div className={tab === 'plot' ? 'h-full' : 'hidden'}>{tab === 'plot' && <Plotter />}</div>
        <div className={tab === 'profiler' ? 'h-full' : 'hidden'}>{tab === 'profiler' && <DWTProfiler />}</div>
        <div className={tab === 'hex' ? 'h-full' : 'hidden'}>{tab === 'hex' && <RawHex />}</div>
        {tab === 'settings' && <Settings />}
      </main>
      {modal === 'commands' && <CommandGenerator onClose={close} />}
      {modal === 'elf' && <ElfDialog onClose={close} />}
      {modal === 'replay' && <ReplayDialog onClose={close} />}
      {modal === 'profiles' && <ProfilesDialog onClose={close} />}
      <LogToasts />
    </div>
  );
}
