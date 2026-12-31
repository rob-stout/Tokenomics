import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { describeInject, injectInto, oneInjectionPerTab, REATTACH_TARGETS, type ReattachApi } from './reattach';
import manifest from './manifest.json';

const GEMINI = 'https://gemini.google.com/*';
const SUNO = 'https://suno.com/*';

function fakeApi(fail: Record<string, Error> = {}) {
  const injected: { tabId: number; files: string[]; world: string }[] = [];
  const api: ReattachApi = {
    permissions: { contains: async () => true },
    scripting: {
      async executeScript({ target, files, world }) {
        const error = fail[files[0] ?? ''];
        if (error) throw error;
        injected.push({ tabId: target.tabId, files, world });
        return [];
      },
    },
  };
  return { api, injected };
}

test('re-attach: Gemini gets its MAIN-world script then its relay; Suno its reader', async () => {
  const f = fakeApi();
  assert.deepEqual(await injectInto(f.api, GEMINI, 1), { ok: true, scripts: [{ file: 'gemini-main' }, { file: 'gemini-watch' }] });
  assert.deepEqual(await injectInto(f.api, SUNO, 2), { ok: true, scripts: [{ file: 'suno-watch' }] });
  assert.deepEqual(f.injected, [
    { tabId: 1, files: ['content/gemini-main.js'], world: 'MAIN' },
    { tabId: 1, files: ['content/gemini-watch.js'], world: 'ISOLATED' },
    { tabId: 2, files: ['content/suno-watch.js'], world: 'ISOLATED' },
  ]);
});

test('re-attach: a MAIN-world injection that throws still lets the relay in, reported per script', async () => {
  const f = fakeApi({ 'content/gemini-main.js': new TypeError('world MAIN is not supported') });
  const report = await injectInto(f.api, GEMINI, 1);
  assert.equal(report.ok, false);
  assert.deepEqual(f.injected.map((i) => i.files[0]), ['content/gemini-watch.js']);
  assert.equal(describeInject(report), 'gemini-main failed (TypeError: world MAIN is not supported), gemini-watch ok');
  assert.deepEqual(await injectInto(f.api, 'https://example.com/*', 1), { ok: false, scripts: [{ file: '?', error: 'not a page reader' }] });
});

test('re-attach: two triggers repairing one tab at once share a single injection', async () => {
  let calls = 0;
  const releases: (() => void)[] = [];
  const release = () => releases.splice(0).forEach((r) => r());
  const inject = oneInjectionPerTab(async () => {
    calls += 1;
    await new Promise<void>((resolve) => releases.push(resolve));
    return { ok: true, scripts: [] };
  });
  const a = inject(GEMINI, 1);
  const b = inject(GEMINI, 1);
  const other = inject(GEMINI, 2);
  assert.equal(a, b);
  assert.notEqual(a, other);
  release();
  await Promise.all([a, b]);
  assert.equal(calls, 2, 'tab 1 once, tab 2 once');
  // Once done, a later repair of the same tab runs again.
  const again = inject(GEMINI, 1);
  assert.equal(calls, 3);
  release();
  await again;
});

test('re-attach: injects the same files, worlds and sites as the manifest', () => {
  const declared = (manifest.content_scripts as { matches: string[]; js: string[]; world?: string }[]).flatMap((cs) =>
    cs.js.map((file) => ({ match: cs.matches.join(','), file, world: cs.world ?? 'ISOLATED' })),
  );
  for (const { pattern, scripts } of REATTACH_TARGETS) {
    assert.ok((manifest.host_permissions as string[]).includes(pattern), pattern);
    for (const { files, world } of scripts) {
      for (const file of files) assert.ok(declared.some((d) => d.match === pattern && d.file === file && d.world === world), file);
    }
  }
});
