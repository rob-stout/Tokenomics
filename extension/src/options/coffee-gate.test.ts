/**
 * Buy Me a Coffee must not exist in the Safari build at all (App Store
 * guideline 3.1.1), only in Chrome/Edge. Bundles the settings page the way
 * build.mjs does, once per target, and checks the output text.
 */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { build } from 'esbuild';

async function bundleOptions(safari: boolean): Promise<string> {
  const result = await build({
    entryPoints: ['src/options/options.tsx'],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'chrome120',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    logLevel: 'silent',
    // Same settings that fold build-time constants in build.mjs.
    minify: true,
    minifySyntax: true,
    define: {
      __TEXT_LABELS_ONLY__: 'false',
      __SAFARI_MAIN_WORLD_SCRIPTS__: 'null',
      __SAFARI_BUILD__: String(safari),
      __DIAGNOSTICS__: 'false',
      __BUILD_STAMP__: '""',
    },
  });
  return result.outputFiles.map((f) => f.text).join('\n');
}

test('coffee gate: the Safari settings bundle has no Buy Me a Coffee text or link', async () => {
  const code = await bundleOptions(true);
  assert.ok(!/buymeacoffee/i.test(code), 'Safari bundle contains the Buy Me a Coffee URL');
  assert.ok(!/Buy Me a Coffee/i.test(code), 'Safari bundle contains the Buy Me a Coffee label');
});

test('coffee gate: the Chrome/Edge settings bundle keeps it', async () => {
  const code = await bundleOptions(false);
  assert.ok(code.includes('https://buymeacoffee.com/robstout'));
  assert.ok(code.includes('Buy Me a Coffee'));
});
