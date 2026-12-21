import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  describeReattach,
  REATTACH_TARGETS,
  reattachOncePerSession,
  reattachPageReaders,
  REATTACHED_KEY,
  tabsToReattach,
  type ReattachApi,
  type ReattachTab,
} from './reattach';
import manifest from './manifest.json';

const GEMINI = 'https://gemini.google.com/*';
const SUNO = 'https://suno.com/*';

function fakeApi(opts: { tabs?: Record<string, ReattachTab[]>; granted?: string[]; failTab?: number; queryFails?: string } = {}) {
  const injected: { tabId: number; files: string[]; world: string }[] = [];
  const asked: string[] = [];
  const api: ReattachApi = {
    tabs: {
      async query({ url }) {
        if (url === opts.queryFails) throw new Error('tabs unavailable');
        return opts.tabs?.[url] ?? [];
      },
    },
    permissions: {
      async contains({ origins }) {
        asked.push(...origins);
        return origins.every((o) => (opts.granted ?? [GEMINI, SUNO]).includes(o));
      },
    },
    scripting: {
      async executeScript({ target, files, world }) {
        if (target.tabId === opts.failTab) throw new Error('Could not execute script on this tab.');
        injected.push({ tabId: target.tabId, files, world });
        return [];
      },
    },
  };
  return { api, injected, asked };
}

test('re-attach: private, discarded, loading and id-less tabs are left alone', () => {
  assert.deepEqual(
    tabsToReattach([{ id: 1 }, { id: 2, incognito: true }, { id: 3, discarded: true }, { id: 4, status: 'loading' }, {}, { id: 5, status: 'complete' }]),
    [1, 5],
  );
});

test('re-attach: Gemini gets its MAIN-world script and its relay, Suno its reader, per open tab', async () => {
  const f = fakeApi({ tabs: { [GEMINI]: [{ id: 1 }], [SUNO]: [{ id: 2 }, { id: 3, incognito: true }] } });
  const results = await reattachPageReaders(f.api);
  assert.deepEqual(f.injected, [
    { tabId: 1, files: ['content/gemini-main.js'], world: 'MAIN' },
    { tabId: 1, files: ['content/gemini-watch.js'], world: 'ISOLATED' },
    { tabId: 2, files: ['content/suno-watch.js'], world: 'ISOLATED' },
  ]);
  assert.equal(describeReattach(results), 'gemini.google.com tab 1 attached; suno.com tab 2 attached');
});

test('re-attach: a site without access is skipped without asking, the other still runs', async () => {
  const f = fakeApi({ tabs: { [GEMINI]: [{ id: 1 }], [SUNO]: [{ id: 2 }] }, granted: [SUNO] });
  const results = await reattachPageReaders(f.api);
  assert.deepEqual(f.injected.map((i) => i.tabId), [2]);
  assert.equal(describeReattach(results), 'gemini.google.com no-access; suno.com tab 2 attached');
});

test('re-attach: one tab refusing or a failing query never stops the rest or rejects', async () => {
  const f = fakeApi({ tabs: { [GEMINI]: [{ id: 1 }, { id: 4 }] }, failTab: 1, queryFails: SUNO });
  const results = await reattachPageReaders(f.api);
  assert.deepEqual(f.injected.map((i) => i.tabId), [4, 4]);
  assert.equal(
    describeReattach(results),
    'gemini.google.com tab 1 failed (Error: Could not execute script on this tab.); gemini.google.com tab 4 attached; ' +
      'suno.com query-failed (Error: tabs unavailable)',
  );
  assert.equal(describeReattach([]), 'nothing to do');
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

test('re-attach: once per browser session, not on every background wake', async () => {
  const data: Record<string, unknown> = {};
  const session = {
    get: async (key: string) => ({ [key]: data[key] }),
    set: async (items: Record<string, unknown>) => void Object.assign(data, items),
  };
  let runs = 0;
  const run = async () => {
    runs += 1;
    return [];
  };
  assert.deepEqual(await reattachOncePerSession(session, run), []);
  assert.equal(await reattachOncePerSession(session, run), null);
  assert.equal(runs, 1);
  assert.equal(data[REATTACHED_KEY], true);
  assert.equal(await reattachOncePerSession(null, run), null, 'no storage.session: left to install/update');
  assert.equal(runs, 1);
});
