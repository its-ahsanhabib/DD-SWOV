// Bundles the Electron main process, preload script and engine worker (incl. src/core) to CJS.
// Usage: node scripts/build-electron.mjs [--watch]
import { build, context } from 'esbuild';
import { pathToFileURL } from 'node:url';

const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
export const options = {
  entryPoints: {
    main: 'electron/main.ts',
    preload: 'electron/preload.ts',
    engineWorker: 'electron/engineWorker.ts',
  },
  outdir: 'dist-electron',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  sourcemap: true,
  external: ['electron'],
  logLevel: 'info',
};

// Only build when run directly (dev-electron.mjs imports `options`).
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  if (watch) {
    const ctx = await context(options);
    await ctx.watch();
  } else {
    await build(options);
  }
}
