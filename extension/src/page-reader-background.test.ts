// Must be imported before anything that imports the polyfill (storage.ts).
import './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { askWithRetries, makeHeal, probeFoundNoTabs, STALE_AFTER_MS, staleCheckDue } from './page-reader-background';
import type { PageReadSummary } from './page-readers';
import type { ReattachApi } from './reattach';

const GEMINI = 'https://gemini.google.com/*';
const SUNO = 'https://suno.com/*';

function summary(found: number[], error = false): PageReadSummary {
  return {
    asked: 0,
    answered: 0,
    queries: [GEMINI, SUNO].map((pattern, i) => (error ? { pattern, found: 0, error: 'Error: x' } : { pattern, found: found[i] ?? 0 })) as PageReadSummary['queries'],
    tabs: [],
  };
}

test('install probe: tried again while no tab is found, at most 3 times', async () => {
  const rounds: number[] = [];
  const waits: number[] = [];
  const results = [summary([0, 0]), summary([0, 0], true), summary([1, 0])];
  const last = await askWithRetries(
    async () => results.shift() ?? summary([0, 0]),
    (_s, attempt) => rounds.push(attempt),
    { sleep: async (ms) => void waits.push(ms) },
  );
  assert.deepEqual(rounds, [1, 2, 3]);
  assert.deepEqual(waits, [10_000, 10_000]);
  assert.equal(last?.queries[0]?.found, 1);
});

test('install probe: stops as soon as a tab is found; gives up after the last try', async () => {
  const rounds: number[] = [];
  await askWithRetries(async () => summary([0, 2]), (_s, a) => rounds.push(a), { sleep: async () => undefined });
  assert.deepEqual(rounds, [1]);
  const none: number[] = [];
  await askWithRetries(async () => summary([0, 0]), (_s, a) => none.push(a), { sleep: async () => undefined });
  assert.deepEqual(none, [1, 2, 3]);
  assert.equal(probeFoundNoTabs(summary([0, 0])), true);
  assert.equal(probeFoundNoTabs(summary([0, 1])), false);
});

test('repair: a site without access is never injected (and never prompted)', async () => {
  let injected = 0;
  const api: ReattachApi = {
    permissions: { contains: async () => false },
    scripting: { executeScript: async () => void (injected += 1) },
  };
  assert.deepEqual(await makeHeal(api)(GEMINI, 1), { attached: 'none', detail: 'no access' });
  assert.equal(injected, 0);
});

test('repair: all, some or none of the scripts went in', async () => {
  const api = (failing: string[]): ReattachApi => ({
    permissions: { contains: async () => true },
    scripting: {
      executeScript: async ({ files }) => {
        if (failing.includes(files[0] ?? '')) throw new Error('nope');
        return [];
      },
    },
  });
  assert.equal((await makeHeal(api([]))(GEMINI, 1)).attached, 'all');
  assert.equal((await makeHeal(api(['content/gemini-main.js']))(GEMINI, 1)).attached, 'some');
  assert.equal((await makeHeal(api(['content/suno-watch.js']))(SUNO, 1)).attached, 'none');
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
