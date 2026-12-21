// Must be imported before anything that imports the polyfill (storage.ts).
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { fakeKeyStore } from './__mocks__/key-store';
import { getTextSize, revokeConsentAndClear, setKeyStoreForTests, setTextSize, TEXT_SIZE_KEY } from './storage';
import { startTrace } from './read-trace-core';
import { flushTraces, installTraceStore, onTraceStorageChange } from './read-trace-store';
import { getLastTraces, READ_TRACES_KEY } from './read-trace';

/** "Stop reading and delete my data" (Settings) takes the read traces and the text size with it. */
test('delete my data: read traces and text size are gone, and a pending trace is not written back', async () => {
  resetMockBrowser();
  setKeyStoreForTests(fakeKeyStore());
  installTraceStore();

  await setTextSize('large');
  startTrace('claude', 'alarm').step('consent', 'ok').step('usage', 'http-403').end();
  await flushTraces();
  assert.equal(await getTextSize(), 'large');
  assert.ok(mockLocal.data[READ_TRACES_KEY]);

  // A read finishing while the user deletes: its trace is queued, not yet written.
  startTrace('grok', 'alarm').step('consent', 'ok').end();
  await revokeConsentAndClear();
  // The background sees the clear (storage.onChanged) and drops what it holds.
  onTraceStorageChange({ [READ_TRACES_KEY]: {}, consent: {} });
  await flushTraces();

  assert.equal(mockLocal.data[READ_TRACES_KEY], undefined);
  assert.equal(mockLocal.data[TEXT_SIZE_KEY], undefined);
  assert.equal(await getTextSize(), 'default');
  assert.deepEqual(await getLastTraces(), {});
});
