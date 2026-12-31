// Must be imported before anything that imports the polyfill (storage.ts).
import { resetMockBrowser } from './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  checkStalePageReaders,
  logRepair,
  REPAIR_WINDOW_MS,
  repairsInWindow,
  INSTALL_PROBE_WINDOW_MS,
  installProbeActive,
  makeHeal,
  REPAIR_LIMIT,
  sitesFound,
  STALE_AFTER_MS,
  staleCheckDue,
  type RepairCounts,
  type RepairLog,
} from './page-reader-background';
import type { PageReadSummary } from './page-readers';
import type { ReattachApi } from './reattach';

const GEMINI = 'https://gemini.google.com/*';
const SUNO = 'https://suno.com/*';

function api(opts: { access?: boolean; failing?: string[] } = {}) {
  let injected = 0;
  const a: ReattachApi = {
    permissions: { contains: async () => opts.access ?? true },
    scripting: {
      executeScript: async ({ files }) => {
        if ((opts.failing ?? []).includes(files[0] ?? '')) throw new Error('nope');
        injected += 1;
        return [];
      },
    },
  };
  return { api: a, injected: () => injected };
}

function memoryCounts(): RepairCounts & { data: RepairLog } {
  const store = { data: {} as RepairLog };
  return Object.assign(store, {
    get: async () => ({ ...store.data }),
    set: async (c: RepairLog) => void (store.data = { ...c }),
  });
}

const yes = async () => true;

test('install probe: runs for 10 minutes while a site is still unfound', () => {
  const now = 1_000_000;
  assert.equal(installProbeActive({ until: now + 60_000, sites: [GEMINI] }, now), true);
  assert.equal(installProbeActive({ until: now + 60_000, sites: [] }, now), false, 'every site found');
  assert.equal(installProbeActive({ until: now, sites: [GEMINI] }, now), false, 'window over');
  assert.equal(installProbeActive(null, now), false);
  assert.equal(installProbeActive({ until: now + INSTALL_PROBE_WINDOW_MS + 1, sites: [GEMINI] }, now), false, 'a clock set back cannot stretch it');
});

test('install probe: a site whose tab was found is done; the other keeps being looked for', () => {
  const summary: PageReadSummary = {
    asked: 1,
    answered: 1,
    queries: [{ pattern: GEMINI, found: 1 }, { pattern: SUNO, found: 0 }],
    tabs: [],
  };
  assert.deepEqual(sitesFound(summary), [GEMINI]);
});

test('repair: nothing is injected before consent, or into a site without access (never prompted)', async () => {
  const a = api();
  assert.deepEqual(await makeHeal(a.api, { consent: async () => false, counts: memoryCounts() })(GEMINI, 1), {
    attached: 'none',
    detail: 'no consent',
  });
  const b = api({ access: false });
  assert.deepEqual(await makeHeal(b.api, { consent: yes, counts: memoryCounts() })(GEMINI, 1), { attached: 'none', detail: 'no access' });
  assert.equal(a.injected() + b.injected(), 0);
});

test('repair: all, some or none of the scripts went in', async () => {
  const heal = (failing: string[]) => makeHeal(api({ failing }).api, { consent: yes, counts: memoryCounts() });
  assert.equal((await heal([])(GEMINI, 1)).attached, 'all');
  assert.equal((await heal(['content/gemini-main.js'])(GEMINI, 1)).attached, 'some');
  assert.equal((await heal(['content/suno-watch.js'])(SUNO, 1)).attached, 'none');
});

test('repair: a tab that stays silent after repair is not repaired again and again', async () => {
  const a = api();
  const counts = memoryCounts();
  let now = 1_000_000;
  const heal = makeHeal(a.api, { consent: yes, counts, now: () => now });
  for (let i = 0; i < REPAIR_LIMIT; i += 1) assert.equal((await heal(SUNO, 7)).attached, 'all');
  assert.deepEqual(await heal(SUNO, 7), { attached: 'none', detail: 'repair limit' });
  assert.deepEqual(await heal(SUNO, 7), { attached: 'none', detail: 'repair limit' });
  assert.equal(a.injected(), REPAIR_LIMIT);
  assert.equal((await heal(SUNO, 8)).attached, 'all', 'other tabs are not affected');
  // Only time lifts the limit (an answered ping no longer does: see the next test).
  now += REPAIR_WINDOW_MS;
  assert.equal((await heal(SUNO, 7)).attached, 'all');
});

test('repair: a slow but healthy tab (its ping answered late, then on time) is still repaired at most twice per window', async () => {
  // Safari: a throttled tab misses the ping deadline on every Refresh, then
  // answers the next ping in time. Before, that answer reset the count.
  const a = api();
  let now = 5_000_000;
  const heal = makeHeal(a.api, { consent: yes, counts: memoryCounts(), now: () => now });
  for (let refresh = 0; refresh < 10; refresh += 1) {
    await heal(GEMINI, 4);
    now += 60_000;
  }
  assert.equal(a.injected() / 2, REPAIR_LIMIT, 'two repairs (two scripts each), not ten');
});

test('repair log: drops old times and keeps the most recently repaired tabs, not the highest tab ids', () => {
  const now = 10 * REPAIR_WINDOW_MS;
  let log: RepairLog = { '999': [now - 5_000], '5': [now - REPAIR_WINDOW_MS - 1] };
  log = logRepair(log, 12, now);
  assert.deepEqual(log, { '999': [now - 5_000], '12': [now] }, 'the expired tab 5 is gone');
  assert.equal(repairsInWindow(log, 12, now), 1);
  assert.equal(repairsInWindow(log, 12, now + REPAIR_WINDOW_MS), 0);
  let many: RepairLog = {};
  for (let id = 0; id < 40; id += 1) many = logRepair(many, 1_000 - id, now + id);
  assert.equal(Object.keys(many).length, 32);
  assert.ok(String(1_000 - 39) in many, 'the latest repaired tab is kept');
  assert.ok(!(String(1_000) in many), 'the earliest repaired tab (highest id) is dropped');
});

test('stale check: due when the reading is old or missing, at most once per stale period', () => {
  const now = 10 * STALE_AFTER_MS;
  assert.equal(staleCheckDue(now, now - 60_000, null), false, 'fresh');
  assert.equal(staleCheckDue(now, now - STALE_AFTER_MS - 1, null), true, 'stale');
  assert.equal(staleCheckDue(now, null, null), true, 'no reading yet');
  assert.equal(staleCheckDue(now, null, now - 60_000), false, 'tried a minute ago');
  assert.equal(staleCheckDue(now, null, now - STALE_AFTER_MS - 1), true, 'tried long ago');
  assert.equal(staleCheckDue(now, null, now + 60_000), true, 'a try "in the future" (clock set back) does not block');
});

test('stale check: someone who never opens these sites costs one tab listing per stale period, then nothing', async () => {
  resetMockBrowser();
  const g = globalThis as unknown as { browser: Record<string, unknown> };
  const queries: unknown[] = [];
  g.browser.tabs = {
    query: async (q: unknown) => (queries.push(q), []),
    sendMessage: async () => undefined,
  };
  g.browser.scripting = { executeScript: async () => [] };
  g.browser.permissions = { contains: async () => true };
  const now = 50 * STALE_AFTER_MS;
  assert.deepEqual(await checkStalePageReaders(now), []);
  assert.deepEqual(queries, [{}], 'one listing of every tab for both sites');
  for (let minute = 1; minute < 12; minute += 1) await checkStalePageReaders(now + minute * 60_000);
  assert.equal(queries.length, 1, 'no tab query on the following heartbeats');
});

test('stale check: a site read by one-shots (its tab cut off) is read every 5 minutes, others every 12', async () => {
  const { staleAfterFor, ORPHAN_STALE_AFTER_MS } = await import('./page-reader-background');
  const now = 100 * STALE_AFTER_MS;
  assert.equal(staleAfterFor(now - 60_000, now), ORPHAN_STALE_AFTER_MS);
  assert.equal(staleAfterFor(undefined, now), STALE_AFTER_MS);
  assert.equal(staleAfterFor(now - 31 * 60_000, now), STALE_AFTER_MS, 'a half-hour-old one-shot no longer counts');
});
