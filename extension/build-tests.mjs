import * as esbuild from 'esbuild';
import { glob, rm, mkdir } from 'node:fs/promises';

const outdir = 'dist-test';

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

const entryPoints = [];
for await (const file of glob('src/**/*.test.ts')) {
  entryPoints.push(file);
}

if (entryPoints.length === 0) {
  console.log('No test files found.');
  process.exit(0);
}

await esbuild.build({
  entryPoints,
  outdir,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'info',
  // Tests pull `import { test } from 'node:test'` etc.; keep node built-ins external.
  // esbuild too: main-world-scripts.test.ts bundles the real MAIN-world scripts.
  external: ['node:*', 'esbuild'],
  // Each test file becomes a self-contained .mjs sibling layout matching src/.
  outbase: 'src',
  outExtension: { '.js': '.mjs' },
  // The self-test's build defines (build.mjs), off as in a normal build.
  define: { __DIAGNOSTICS__: 'false', __BUILD_STAMP__: '""', __SAFARI_BUILD__: 'false' },
});

console.log(`Test bundles → ${outdir}/`);
