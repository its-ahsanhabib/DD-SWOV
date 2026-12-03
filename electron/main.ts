/**
 * Electron main process. The SWO engine (TCP, decoding, profiling) runs in a dedicated Node worker
 * thread so heavy parsing never blocks window management; its 16 ms batches are forwarded to the
 * renderer over IPC unchanged.
 */
import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import type { EngineCommand, EngineEvent } from '../src/core/protocol';

interface PickFileOptions {
  title?: string;
  save?: boolean;
  defaultPath?: string;
  filters?: { name: string; extensions: string[] }[];
}

let win: BrowserWindow | null = null;
let worker: Worker | null = null;
let quitting = false;

function startWorker(): void {
  const recordingsDir = path.join(app.getPath('documents'), 'SWO Recordings');
  // In packaged builds the worker script is unpacked next to app.asar (see electron-builder.yml).
  const script = path.join(__dirname, 'engineWorker.cjs').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  worker = new Worker(script, { workerData: { recordingsDir } });
  worker.on('message', (e: EngineEvent) => {
    if (win && !win.isDestroyed()) win.webContents.send('swo:event', e);
  });
  worker.on('error', (err) => {
    console.error('[engine worker] crashed:', err);
    win?.webContents.send('swo:event', { kind: 'log', level: 'error', message: `Engine worker crashed: ${err.message}` } satisfies EngineEvent);
  });
  worker.on('exit', (code) => {
    worker = null;
    if (code !== 0 && !quitting) {
      console.error(`[engine worker] exited with code ${code}; restarting`);
      startWorker();
    }
  });
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1500,
    height: 950,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#020617',
    title: 'STM32 SWO Viewer',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  // Open external links in the system browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (ev, url) => {
    if (devUrl && url.startsWith(devUrl)) return;
    ev.preventDefault();
  });
  win.on('closed', () => {
    win = null;
  });
}

ipcMain.on('swo:command', (_e, cmd: EngineCommand) => {
  worker?.postMessage(cmd);
});

ipcMain.handle('swo:pickFile', async (_e, opts: PickFileOptions): Promise<string | null> => {
  if (!win) return null;
  if (opts.save) {
    const r = await dialog.showSaveDialog(win, { title: opts.title, defaultPath: opts.defaultPath, filters: opts.filters });
    return r.canceled || !r.filePath ? null : r.filePath;
  }
  const r = await dialog.showOpenDialog(win, { title: opts.title, defaultPath: opts.defaultPath, filters: opts.filters, properties: ['openFile'] });
  return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
});

void app.whenReady().then(() => {
  if (!process.env.VITE_DEV_SERVER_URL) {
    // Packaged build: strict CSP (the dev server needs inline scripts for React fast refresh).
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:"],
        },
      });
    });
  }
  startWorker();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  quitting = true;
  void worker?.terminate();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
