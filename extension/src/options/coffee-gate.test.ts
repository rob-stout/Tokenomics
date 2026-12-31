/**
 * Buy Me a Coffee must not exist in the Safari build at all (App Store
 * guideline 3.1.1), only in Chrome/Edge. Bundles the settings page with the
 * real Safari plugin from build-safari.mjs, unminified (as a --watch build
 * is), and runs the real bundle check that the App Store script uses.
 */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { checkSafariBundle, safariStubs } from '../../build-safari.mjs';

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
    // As in a --watch build: nothing folds dead branches away.
    minify: false,
    minifySyntax: false,
    define: {
      __TEXT_LABELS_ONLY__: 'false',
      __SAFARI_MAIN_WORLD_SCRIPTS__: 'null',
      __SAFARI_BUILD__: String(safari),
      __DIAGNOSTICS__: 'false',
      __BUILD_STAMP__: '""',
    },
    plugins: safari ? [safariStubs()] : [],
  });
  return result.outputFiles.map((f) => f.text).join('\n');
}

test('coffee gate: an unminified Safari settings bundle has no Buy Me a Coffee text or link', async () => {
  const code = await bundleOptions(true);
  assert.ok(!/buymeacoffee/i.test(code), 'Safari bundle contains the Buy Me a Coffee URL');
  assert.ok(!/Buy Me a Coffee/i.test(code), 'Safari bundle contains the Buy Me a Coffee label');
});

test('coffee gate: the Chrome/Edge settings bundle keeps it', async () => {
  const code = await bundleOptions(false);
  assert.ok(code.includes('https://buymeacoffee.com/robstout'));
  assert.ok(code.includes('Buy Me a Coffee'));
});

test('bundle check: flags the coffee link and inline source maps, passes a clean bundle', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'safari-check-'));
  try {
    await mkdir(join(dir, 'options'));
    await writeFile(join(dir, 'options', 'options.js'), 'export const ok = 1;\n');
    assert.deepEqual(await checkSafariBundle(dir), []);
    await writeFile(join(dir, 'options', 'options.js'), 'a="https://buymeacoffee.com/x";\n//# sourceMappingURL=data:application/json;base64,e30=\n');
    const problems = await checkSafariBundle(dir);
    assert.equal(problems.length, 2);
    assert.match(problems.join('\n'), /Buy Me a Coffee link/);
    assert.match(problems.join('\n'), /inline source map/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
