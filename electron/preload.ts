/**
 * Preload: exposes a minimal, typed bridge to the renderer (context isolation stays on; no Node APIs
 * leak into the page). The UI's transport layer detects `window.swoBridge` and uses IPC.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

contextBridge.exposeInMainWorld('swoBridge', {
  send: (cmd: unknown) => ipcRenderer.send('swo:command', cmd),
  onEvent: (cb: (e: unknown) => void) => {
    const listener = (_e: IpcRendererEvent, ev: unknown) => cb(ev);
    ipcRenderer.on('swo:event', listener);
    return () => {
      ipcRenderer.removeListener('swo:event', listener);
    };
  },
  pickFile: (opts: unknown) => ipcRenderer.invoke('swo:pickFile', opts) as Promise<string | null>,
  platform: process.platform,
});
