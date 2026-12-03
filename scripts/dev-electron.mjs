// Development launcher for desktop mode: Vite dev server (renderer, HMR) + esbuild watch (main,
// preload, engine worker) + Electron, restarted whenever the main-process bundle changes.
import { createServer } from 'vite';
import { context } from 'esbuild';
import { spawn } from 'node:child_process';
import electronPath from 'electron';
import { options } from './build-electron.mjs';

const vite = await createServer({ configFile: 'vite.config.ts' });
await vite.listen();
const url = vite.resolvedUrls?.local?.[0] ?? 'http://localhost:5173/';
console.log(`[dev-electron] renderer at ${url}`);

/** @type {import('node:child_process').ChildProcess | null} */
let child = null;
let restarting = false;

function launch() {
  if (child) {
    restarting = true;
    child.kill();
  }
  child = spawn(String(electronPath), ['.'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_DEV_SERVER_URL: url },
  });
  child.on('exit', () => {
    if (restarting) {
      restarting = false;
      return;
    }
    // Window closed by the user: stop everything.
    void vite.close();
    process.exit(0);
  });
}

const ctx = await context({
  ...options,
  plugins: [
    {
      name: 'restart-electron',
      setup(b) {
        b.onEnd((result) => {
          if (result.errors.length === 0) launch();
        });
      },
    },
  ],
});
await ctx.watch();
