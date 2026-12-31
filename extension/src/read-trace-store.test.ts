// Must be imported before anything that imports the polyfill (storage.ts).
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { startTrace } from './read-trace-core';
import { flushTraces, installTraceStore, onTraceStorageChange, resetTraceStore, SEEN_WRITE_MS } from './read-trace-store';
import { getLastFailedTraces, getLastTraces, READ_TRACES_KEY } from './read-trace';

installTraceStore();

/** Counts storage writes of the traces key. */
function countWrites(): { count: number; restore: () => void } {
  const original = mockLocal.set;
  const counter = { count: 0, restore: () => (mockLocal.set = original) };
  mockLocal.set = async (items) => {
    if (READ_TRACES_KEY in items) counter.count += 1;
    return original(items);
  };
  return counter;
}

function read(provider: 'claude' | 'grok', ok: boolean, now: number): void {
  const t = startTrace(provider, 'alarm', { now: () => now });
  t.step('consent', 'ok').step('usage', ok ? 'ok' : 'http-500');
  t.end();
}

test('store: traces finishing together are written in one batch, read back through the API', async () => {
  resetMockBrowser();
  resetTraceStore();
  const writes = countWrites();
  try {
    read('claude', true, 1_700_000_000_000);
    read('grok', false, 1_700_000_000_000);
    await flushTraces();
    assert.equal(writes.count, 1);
    const last = await getLastTraces();
    assert.deepEqual(Object.keys(last).sort(), ['claude', 'grok']);
    assert.equal(last.claude?.ok, true);
    const failed = await getLastFailedTraces();
    assert.deepEqual(Object.keys(failed), ['grok'], 'the last trace counts when it failed');
  } finally {
    writes.restore();
  }
});

test('store: an identical success is not written again within the refresh time; a failure is', async () => {
  resetMockBrowser();
  resetTraceStore();
  const writes = countWrites();
  try {
    read('claude', true, 1_700_000_000_000);
    await flushTraces();
    read('claude', true, 1_700_000_300_000);
    await flushTraces();
    assert.equal(writes.count, 1, 'same shape five minutes later: no write');
    read('claude', false, 1_700_000_600_000);
    await flushTraces();
    read('claude', true, 1_700_000_900_000);
    await flushTraces();
    assert.equal(writes.count, 3);
    const failed = await getLastFailedTraces();
    assert.equal(failed.claude?.steps[1]?.result, 'http-500', 'the failure survives the success after it');
    assert.equal((await getLastTraces()).claude?.ok, true);
  } finally {
    writes.restore();
  }
});

test('store: nothing is written without consent, and nothing is kept for later', async () => {
  resetMockBrowser({ consent: false });
  resetTraceStore();
  read('claude', true, 1_700_000_000_000);
  await flushTraces();
  assert.equal(mockLocal.data[READ_TRACES_KEY], undefined);
  // Consent arrives: the earlier trace is not written with the next batch.
  resetMockBrowser();
  read('grok', true, 1_700_000_060_000);
  await flushTraces();
  assert.deepEqual(Object.keys(await getLastTraces()), ['grok']);
});

test('store: deleting the data (storage cleared) is not undone by the in-memory copy', async () => {
  resetMockBrowser();
  resetTraceStore();
  read('claude', false, 1_700_000_000_000);
  await flushTraces();
  assert.ok(mockLocal.data[READ_TRACES_KEY]);
  // "Stop reading and delete my data": storage.local.clear(), then a re-grant.
  await mockLocal.clear();
  onTraceStorageChange({ [READ_TRACES_KEY]: {}, consent: {} });
  resetMockBrowser();
  read('grok', true, 1_700_000_060_000);
  await flushTraces();
  const last = await getLastTraces();
  assert.deepEqual(Object.keys(last), ['grok'], 'the deleted claude trace did not come back');
});

test('store: a repeat only moves its seen time, written at most every few minutes', async () => {
  resetMockBrowser();
  resetTraceStore();
  const writes = countWrites();
  const realNow = Date.now;
  let clock = 1_700_000_000_000;
  Date.now = () => clock;
  try {
    read('claude', true, 1_700_000_000_000);
    await flushTraces();
    read('claude', true, 1_700_000_120_000);
    await flushTraces();
    assert.equal(writes.count, 1, 'two minutes later: not written');
    assert.equal((await getLastTraces()).claude?.seen, undefined);
    clock += SEEN_WRITE_MS;
    read('claude', true, 1_700_000_360_000);
    await flushTraces();
    assert.equal(writes.count, 2, 'past the interval: the seen time goes out');
    assert.equal((await getLastTraces()).claude?.seen, Math.floor(1_700_000_360_000 / 60_000) * 60_000);
  } finally {
    Date.now = realNow;
    writes.restore();
  }
});
