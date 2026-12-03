import { useState } from 'react';
import { useApp, type ConnectionProfile } from '../store/appStore';
import { transport } from '../transport';
import { chooseFile, downloadFile } from '../lib/files';
import { Button, Input, Modal } from './ui';

export function ProfilesDialog({ onClose }: { onClose: () => void }) {
  const profiles = useApp((s) => s.profiles);
  const saveProfile = useApp((s) => s.saveProfile);
  const loadProfile = useApp((s) => s.loadProfile);
  const deleteProfile = useApp((s) => s.deleteProfile);
  const importProfiles = useApp((s) => s.importProfiles);
  const pushLog = useApp((s) => s.pushLog);
  const [name, setName] = useState('');

  const load = (p: ConnectionProfile) => {
    loadProfile(p.name);
    if (p.elfPath) transport.send({ cmd: 'loadElf', path: p.elfPath, watch: useApp.getState().elfWatch });
    pushLog('info', `Profile “${p.name}” loaded`);
    onClose();
  };

  const doImport = async () => {
    const f = await chooseFile('.json,application/json');
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text()) as unknown;
      const list = (Array.isArray(parsed) ? parsed : [parsed]) as ConnectionProfile[];
      importProfiles(list);
      pushLog('info', `Imported ${list.length} profile(s) from ${f.name}`);
    } catch (e) {
      pushLog('error', `Import failed: ${(e as Error).message}`);
    }
  };

  return (
    <Modal title="Connection profiles" onClose={onClose} width="max-w-2xl">
      <div className="flex flex-col gap-3">
        <div className="flex gap-2">
          <Input className="flex-1" placeholder="Profile name (e.g. F407 @168MHz, OpenOCD)" value={name} onChange={(e) => setName(e.target.value)} />
          <Button
            variant="primary"
            disabled={!name.trim()}
            onClick={() => {
              saveProfile(name.trim());
              setName('');
            }}
          >
            Save current
          </Button>
        </div>
        <div className="text-[11px] text-slate-500">A profile stores host, port, CPU clock, SWO baud, TPIU, port mapping, plot channels and ELF path.</div>
        <div className="divide-y divide-slate-800 rounded border border-slate-800">
          {profiles.length === 0 && <div className="p-4 text-center text-xs text-slate-600">No saved profiles.</div>}
          {profiles.map((p) => (
            <div key={p.name} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-sm text-slate-200">{p.name}</div>
                <div className="truncate font-mono text-[11px] text-slate-500">
                  {p.host}:{p.port} · {(p.cpuClockHz / 1e6).toFixed(1)} MHz · {(p.swoBaud / 1e6).toFixed(3)} Mbaud{p.tpiu ? ' · TPIU' : ''}
                  {p.elfPath ? ` · ${p.elfPath}` : ''}
                </div>
              </div>
              <Button onClick={() => load(p)}>Load</Button>
              <Button variant="ghost" onClick={() => deleteProfile(p.name)}>
                Delete
              </Button>
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <Button onClick={() => downloadFile('swo-profiles.json', JSON.stringify(profiles, null, 2), 'application/json')} disabled={profiles.length === 0}>
            Export JSON
          </Button>
          <Button onClick={() => void doImport()}>Import JSON…</Button>
        </div>
      </div>
    </Modal>
  );
}
