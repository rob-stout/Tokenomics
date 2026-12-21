// Must be imported before anything that imports the polyfill (storage.ts).
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import type { ExtensionMessage, ExtensionResponse } from './messages';

/**
 * Refresh's page-reader wiring, driven through the worker's real onMessage:
 * it asks each open Gemini/Suno tab to read now, and the tab's answer comes
 * back as its own PAGE_READ_DONE message. Only the all-backed-off path is
 * driven end to end here: the other path also polls every cookie provider,
 * which needs the site-fetch stack this harness doesn't fake.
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

const sent: { tabId: number; message: { kind: string; id: string } }[] = [];
let answered = false;
g.browser.tabs = {
  async query({ url }: { url: string }) {
    return url.startsWith('https://gemini.google.com') ? [{ id: 7, incognito: false }] : [];
  },
  async sendMessage(tabId: number, message: { kind: string; id: string }) {
    sent.push({ tabId, message });
    // The content script answers later, as its own message from the tab.
    setTimeout(() => {
      answered = true;
      void onMessage[0]?.(
        { kind: 'PAGE_READ_DONE', id: message.id, outcome: { site: 'gemini', consent: true, read: 'ok', relay: 'ok' } },
        { tab: { id: tabId }, url: 'https://gemini.google.com/app' },
      );
    }, 30);
    // Safari's empty reply: ignored.
    return undefined;
  },
};

async function loadWorker(): Promise<void> {
  if (onMessage.length > 0) return;
  g.chrome.runtime.sendNativeMessage ??= () => undefined;
  await import('./background');
}

const send = (msg: ExtensionMessage, sender?: { tab?: { id?: number }; url?: string }) => (onMessage[0] as Listener)(msg, sender);

test('worker: Refresh asks the open Gemini tab to read now and waits for its PAGE_READ_DONE (all backed off)', async () => {
  resetMockBrowser();
  await loadWorker();
  const until = Date.now() + 60_000;
  for (const key of ['claudeBackoff', 'midjourneyBackoff', 'elevenLabsBackoff', 'grokBackoff', 'perplexityBackoff', 'leonardoBackoff', 'udioBackoff']) {
    mockLocal.data[key] = { until, nextDelayMs: 600_000 };
  }
  const response = await send({ kind: 'REFRESH_REQUESTED' });
  assert.deepEqual(response, { kind: 'REFRESH_BACKOFF', until });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.tabId, 7);
  assert.equal(sent[0]?.message.kind, 'PAGE_READ_NOW');
  assert.equal(typeof sent[0]?.message.id, 'string');
  assert.equal(answered, true, 'the reply waited for the tab’s answer, not the send');
});

test('worker: a PAGE_READ_DONE nobody waits for is acknowledged and ignored, even without consent', async () => {
  resetMockBrowser({ consent: false });
  await loadWorker();
  assert.deepEqual(await send({ kind: 'PAGE_READ_DONE', id: 'stale', outcome: { site: 'suno', consent: true, read: 'ok', relay: 'ok' } }, { tab: { id: 3 } }), {
    kind: 'ACK',
  });
});
