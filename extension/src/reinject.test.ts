import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { describeReinject, REINJECT_TARGETS, reinjectOpenTabs, type ReinjectApi, type ReinjectTab } from './reinject';
import { REATTACH_TARGETS } from './reattach';
import manifest from './manifest.json';

function fakeApi(tabs: Record<string, ReinjectTab[]>, { denied = [] as string[], failTab = -1 } = {}) {
  const injected: { tabId: number; files: string[]; world: string }[] = [];
  const api: ReinjectApi = {
    tabs: { query: async ({ url }) => tabs[url] ?? [] },
    permissions: { contains: async ({ origins }) => !denied.includes(origins[0] ?? '') },
    scripting: {
      async executeScript({ target, files, world }) {
        if (target.tabId === failTab) throw new Error('No tab with id');
        injected.push({ tabId: target.tabId, files, world });
        return [];
      },
    },
  };
  return { api, injected };
}

const yes = async () => true;

test('every ISOLATED manifest script outside the page readers is put back, on exactly its sites', () => {
  const pageReaderSites = new Set(REATTACH_TARGETS.map((t) => t.pattern));
  const expected = new Map<string, Set<string>>();
  for (const cs of manifest.content_scripts as { matches: string[]; js: string[]; world?: string }[]) {
    if (cs.world === 'MAIN') continue;
    for (const pattern of cs.matches) {
      if (pageReaderSites.has(pattern)) continue;
      const files = expected.get(pattern) ?? new Set<string>();
      for (const f of cs.js) files.add(f);
      expected.set(pattern, files);
    }
  }
  const actual = new Map(REINJECT_TARGETS.map((t) => [t.pattern, new Set(t.files)]));
  assert.deepEqual(actual, expected);
});

test('injects into loaded tabs only, ISOLATED world, per site', async () => {
  const { api, injected } = fakeApi({
    'https://chatgpt.com/*': [{ id: 1, status: 'complete' }, { id: 2, discarded: true }, { id: 3, status: 'unloaded' }, { id: 4, incognito: true }],
    'https://elevenlabs.io/*': [{ id: 5, status: 'loading' }],
  });
  const reports = await reinjectOpenTabs(api, yes);
  assert.deepEqual(injected, [
    { tabId: 1, files: ['content/activity-watch.js', 'content/chatgpt-watch.js'], world: 'ISOLATED' },
    { tabId: 5, files: ['content/elevenlabs-grab.js'], world: 'ISOLATED' },
  ]);
  assert.equal(describeReinject(reports), 'chatgpt.com 1, elevenlabs.io 1');
});

test('nothing without consent; nothing on a site without access; a failing tab is counted, not thrown', async () => {
  const tabs = { 'https://claude.ai/*': [{ id: 7 }], 'https://grok.com/*': [{ id: 8 }, { id: 9 }] };
  const none = fakeApi(tabs);
  assert.deepEqual(await reinjectOpenTabs(none.api, async () => false), []);
  assert.equal(none.injected.length, 0);

  const some = fakeApi(tabs, { denied: ['https://claude.ai/*'], failTab: 9 });
  const reports = await reinjectOpenTabs(some.api, yes);
  assert.deepEqual(some.injected.map((i) => i.tabId), [8]);
  assert.equal(describeReinject(reports), 'grok.com 1 (1 failed)');
  assert.equal(describeReinject([]), 'no open tabs');
});
