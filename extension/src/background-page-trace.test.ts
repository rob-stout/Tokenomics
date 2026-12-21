// Must be imported before anything that imports the polyfill (storage.ts).
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { after, test } from 'node:test';
import { strict as assert } from 'node:assert';
import type { ExtensionMessage, ExtensionResponse } from './messages';
import { setTraceSink, type ReadTrace } from './read-trace-core';

/**
 * Page-reader traces through the real worker: a Refresh with a Gemini tab
 * whose reading arrives during the "read now" leaves ONE trace for that
 * read (the store folded in); a reading sent on the tab's own timer leaves
 * its own; with no tab open nothing fails.
 */
type Listener = (msg: unknown, sender?: { tab?: { id?: number }; url?: string }) => Promise<ExtensionResponse | undefined>;
const onMessage: Listener[] = [];
const ignore = { addListener: () => undefined };
const g = globalThis as any;
Object.assign(g.browser.runtime, {
  onMessage: { addListener: (fn: Listener) => onMessage.push(fn) },
  onInstalled: ignore,
  onStartup: ignore,
});
g.browser.alarms = { onAlarm: ignore, create: async () => undefined, clear: async () => true, get: async () => undefined };
g.browser.action = { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined };
g.browser.storage.onChanged = ignore;
g.__SAFARI_MAIN_WORLD_SCRIPTS__ = null;
g.__DIAGNOSTICS__ = false;
g.chrome.runtime.sendNativeMessage ??= () => undefined;
g.chrome.storage ??= { local: { get: (_k: unknown, cb: (i: object) => void) => cb({}), set: (_i: unknown, cb?: () => void) => cb?.() } };

const SNAPSHOT = {
  provider: 'geminiConsumer',
  shortWindow: { label: 'Daily', utilization: 10, resetsAt: new Date(Date.now() + 3 * 3600_000).toISOString(), windowDurationSec: 86_400 },
  longWindow: null,
  extras: {},
  planLabel: 'Gemini',
  capturedAt: 1,
  estimated: false,
};
const GEMINI_TAB = { tab: { id: 7 }, url: 'https://gemini.google.com/app' };

let geminiTabs: { id: number; incognito?: boolean }[] = [];
g.browser.tabs = {
  async query({ url }: { url?: string }) {
    return url === undefined || url.startsWith('https://gemini.google.com') ? geminiTabs : [];
  },
  async sendMessage(tabId: number, message: { kind: string; id: string }) {
    // The tab relays its reading, then answers the read-now, as the content script does.
    setTimeout(async () => {
      await send({ kind: 'GEMINI_USAGE', snapshot: { ...SNAPSHOT, capturedAt: Date.now() } } as ExtensionMessage, GEMINI_TAB);
      await send(
        { kind: 'PAGE_READ_DONE', id: message.id, outcome: { site: 'gemini', consent: true, read: 'ok', relay: 'ok' } } as ExtensionMessage,
        { tab: { id: tabId }, url: GEMINI_TAB.url },
      );
    }, 10);
    return undefined;
  },
};

await import('./background');
const send = (msg: ExtensionMessage, sender?: { tab?: { id?: number }; url?: string }) => (onMessage[0] as Listener)(msg, sender);

after(() => setTraceSink(null));

/** Every provider backed off, so Refresh only asks the page readers. */
function backOffCookieReaders(): void {
  const until = Date.now() + 60_000;
  for (const key of ['claudeBackoff', 'midjourneyBackoff', 'elevenLabsBackoff', 'grokBackoff', 'perplexityBackoff', 'leonardoBackoff', 'udioBackoff']) {
    mockLocal.data[key] = { until, nextDelayMs: 600_000 };
  }
}

async function geminiTraces(run: () => Promise<unknown>): Promise<ReadTrace[]> {
  const seen: ReadTrace[] = [];
  setTraceSink((t) => seen.push(t));
  await run();
  return seen.filter((t) => t.provider === 'geminiConsumer');
}

test('worker: a reading that arrives during Refresh’s read-now is part of that read’s one trace', async () => {
  resetMockBrowser();
  backOffCookieReaders();
  geminiTabs = [{ id: 7, incognito: false }];
  const traces = await geminiTraces(() => send({ kind: 'REFRESH_REQUESTED' }));
  assert.equal(traces.length, 1, 'one read, one trace');
  assert.equal(traces[0]?.trigger, 'refresh');
  assert.equal(traces[0]?.ok, true);
  assert.deepEqual(
    traces[0]?.steps.map((s) => `${s.step} ${s.result}`),
    ['tabs ok', 'ask ok', 'page-consent ok', 'read ok', 'relay ok', 'store ok', 'sync ok'],
  );
  assert.ok(mockLocal.data['geminiConsumerSnapshot']);
});

test('worker: a reading from the tab’s own timer leaves its own `page` trace', async () => {
  resetMockBrowser();
  const traces = await geminiTraces(() =>
    send({ kind: 'GEMINI_USAGE', snapshot: { ...SNAPSHOT, shortWindow: { ...SNAPSHOT.shortWindow, utilization: 20 } } } as ExtensionMessage, GEMINI_TAB),
  );
  assert.equal(traces.length, 1);
  assert.equal(traces[0]?.trigger, 'page');
  assert.deepEqual(traces[0]?.steps.map((s) => `${s.step} ${s.result}`), ['consent ok', 'store ok', 'sync ok']);
});

test('worker: Refresh with no Gemini tab open records no failure for Gemini', async () => {
  resetMockBrowser();
  backOffCookieReaders();
  geminiTabs = [];
  const traces = await geminiTraces(() => send({ kind: 'REFRESH_REQUESTED' }));
  assert.equal(traces.length, 1);
  assert.equal(traces[0]?.outcome, 'not-attempted');
  assert.deepEqual(traces[0]?.steps.map((s) => `${s.step} ${s.result}`), ['tabs no-tab']);
});

test('worker: a reading from a private-window tab leaves no trace', async () => {
  resetMockBrowser();
  const traces = await geminiTraces(() =>
    send(
      { kind: 'GEMINI_USAGE', snapshot: { ...SNAPSHOT, shortWindow: { ...SNAPSHOT.shortWindow, utilization: 33 } } } as ExtensionMessage,
      { tab: { id: 9, incognito: true }, url: GEMINI_TAB.url } as { tab: { id: number } },
    ),
  );
  assert.deepEqual(traces, []);
});
