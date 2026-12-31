// Builds the UI into dist/. The demo entry fakes the Windows side so every screen opens in a browser.
import { build } from 'esbuild';
import { cpSync, rmSync } from 'node:fs';

process.chdir(import.meta.dirname);
rmSync('dist', { recursive: true, force: true });
await build({
  entryPoints: { demo: 'src/demo.tsx', screens: 'src/demo-data.ts', panel: 'src/panel.css' },
  outdir: 'dist',
  bundle: true,
  format: 'esm',
  target: 'chrome120',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  loader: { '.svg': 'dataurl' },
});
cpSync('src/demo.html', 'dist/demo.html');
