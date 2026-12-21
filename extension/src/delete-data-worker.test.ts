// Must be imported before anything that imports the polyfill (storage.ts).
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { fakeKeyStore } from './__mocks__/key-store';
import { revokeConsentAndClear, setKeyStoreForTests, setTextSize, TEXT_SIZE_KEY } from './storage';
import { flushTraces } from './read-trace-store';
import { READ_TRACES_KEY } from './read-trace';

/**
 * "Stop reading and delete my data" through the real worker: its own
 * storage.onChanged listener drops the traces it holds, so a read finishing
 * during the delete writes nothing back after the user agrees again.
 */
type Changes = Record<string, { oldValue?: unknown; newValue?: unknown }>;
const onChanged: ((changes: Changes, area: string) => void)[] = [];
const ignore = { addListener: () => undefined };
const g = globalThis as any;
Object.assign(g.browser.runtime, { onMessage: ignore, onInstalled: ignore, onStartup: ignore });
g.browser.alarms = { onAlarm: ignore, create: async () => undefined, clear: async () => true };
g.browser.action = { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined };
g.browser.storage.onChanged = { addListener: (fn: (typeof onChanged)[number]) => onChanged.push(fn) };
g.__SAFARI_MAIN_WORLD_SCRIPTS__ = null;
g.__DIAGNOSTICS__ = false;
g.chrome.runtime.sendNativeMessage ??= () => undefined;
g.chrome.storage ??= { local: { get: (_k: unknown, cb: (i: object) => void) => cb({}), set: (_i: unknown, cb?: () => void) => cb?.() } };

const bg = await import('./background');

/** What a real storage.local.clear() reports to listeners: every key removed. */
async function clearLikeTheBrowser(): Promise<void> {
  const before = { ...mockLocal.data };
  await revokeConsentAndClear();
  const changes: Changes = {};
  for (const [key, oldValue] of Object.entries(before)) changes[key] = { oldValue };
  for (const listener of onChanged) listener(changes, 'local');
}

test('delete my data (worker): traces and text size go, and a read finishing meanwhile writes nothing back', async () => {
  resetMockBrowser();
  setKeyStoreForTests(fakeKeyStore());
  await setTextSize('large');
  g.fetch = async () => new Response('{}', { status: 500 });
  await bg.pollClaude('alarm').catch(() => undefined);
  await flushTraces();
  assert.ok(mockLocal.data[READ_TRACES_KEY], 'a trace was stored');

  // A read finishes while the user deletes: its trace waits in the worker.
  await bg.pollGrok('alarm').catch(() => undefined);
  await clearLikeTheBrowser();
  assert.equal(mockLocal.data[READ_TRACES_KEY], undefined);
  assert.equal(mockLocal.data[TEXT_SIZE_KEY], undefined);

  // The user agrees again: the pending trace from before the delete is gone.
  resetMockBrowser();
  await flushTraces();
  assert.equal(mockLocal.data[READ_TRACES_KEY], undefined);
});
