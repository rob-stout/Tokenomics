import * as esbuild from 'esbuild';
import { glob, rm, mkdir } from 'node:fs/promises';

const outdir = 'dist-test';

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

// `*.safari.test.ts` run with the Safari build's define (the in-tab route,
// per-provider tab states); every other test with the Chrome/Edge one.
const chromeTests = [];
const safariTests = [];
for await (const file of glob('src/**/*.test.ts')) {
  (file.endsWith('.safari.test.ts') ? safariTests : chromeTests).push(file);
}

if (chromeTests.length + safariTests.length === 0) {
  console.log('No test files found.');
  process.exit(0);
}

const shared = {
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
};

// The self-test's build defines (build.mjs), off as in a normal build.
const defines = (safari) => ({ __DIAGNOSTICS__: 'false', __BUILD_STAMP__: '""', __SAFARI_BUILD__: String(safari) });

if (chromeTests.length > 0) await esbuild.build({ ...shared, entryPoints: chromeTests, define: defines(false) });
if (safariTests.length > 0) await esbuild.build({ ...shared, entryPoints: safariTests, define: defines(true) });

console.log(`Test bundles → ${outdir}/`);
