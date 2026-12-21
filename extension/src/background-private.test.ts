// Must be imported before anything that imports the polyfill (storage.ts).
import { mockLocal, mockSession, resetMockBrowser } from './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import type { ExtensionResponse } from './messages';
import { setTraceSink, type ReadTrace } from './read-trace-core';
import { CONTENT_SCRIPT_MESSAGES, dropPrivateMessage } from './private-windows';

/**
 * Private windows are never read: through the real worker, every message a
 * content script can send is dropped when it comes from a private tab —
 * nothing stored (local or session), traced, fetched, asked of a tab or
 * sent to the Mac — and the same message from a normal tab still works.
 */
type Sender = { tab?: { id?: number; incognito?: boolean }; url?: string };
type Listener = (msg: unknown, sender?: Sender) => Promise<ExtensionResponse | undefined>;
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

let nativeSends = 0;
let tabCalls = 0;
let fetches = 0;
g.chrome.runtime.sendNativeMessage = () => {
  nativeSends += 1;
};
g.chrome.storage ??= { local: { get: (_k: unknown, cb: (i: object) => void) => cb({}), set: (_i: unknown, cb?: () => void) => cb?.() } };
g.browser.tabs = {
  query: async () => {
    tabCalls += 1;
    return [];
  },
  sendMessage: async () => {
    tabCalls += 1;
    return undefined;
  },
};
g.fetch = async () => {
  fetches += 1;
  return new Response('{}', { status: 500 });
};

await import('./background');
const send = (msg: unknown, sender: Sender) => (onMessage[0] as Listener)(msg, sender);

const SNAPSHOT = {
  provider: 'geminiConsumer',
  shortWindow: { label: 'Daily', utilization: 10, resetsAt: '2030-01-01T00:00:00Z', windowDurationSec: 86_400 },
  longWindow: null,
  extras: {},
  planLabel: 'Gemini',
  capturedAt: 1,
};

/** One message of every kind a content script sends (fake values). */
const MESSAGES: Record<string, unknown> = {
  GEMINI_USAGE: { kind: 'GEMINI_USAGE', snapshot: SNAPSHOT },
  SUNO_BILLING: { kind: 'SUNO_BILLING', billing: { totalCreditsLeft: 10, monthlyLimit: 50, monthlyUsage: 40, isActive: true } },
  ELEVENLABS_TOKEN: { kind: 'ELEVENLABS_TOKEN', token: 'fake-elevenlabs-token' },
  LEONARDO_TOKEN: { kind: 'LEONARDO_TOKEN', idToken: 'fake-leonardo-token', userSub: 'fake-sub' },
  CHATGPT_MESSAGE: { kind: 'CHATGPT_MESSAGE', model: 'gpt-fake', ts: 1 },
  SITE_OPENED: { kind: 'SITE_OPENED', provider: 'claude' },
  SITE_ACTIVITY: { kind: 'SITE_ACTIVITY', provider: 'claude' },
  PAGE_READ_DONE: { kind: 'PAGE_READ_DONE', id: 'x', outcome: { site: 'gemini', consent: true, read: 'ok', relay: 'ok' } },
  PAGE_READER_PONG: { kind: 'PAGE_READER_PONG', id: 'x', site: 'gemini' },
  PAGE_READER_STATUS: { kind: 'PAGE_READER_STATUS', site: 'gemini', copy: 'abc', status: 'started' },
};

const PRIVATE: Sender = { tab: { id: 9, incognito: true }, url: 'https://example.test/' };

test('every content-script message kind is covered here', () => {
  assert.deepEqual(Object.keys(MESSAGES).sort(), [...CONTENT_SCRIPT_MESSAGES].sort());
});

for (const [kind, message] of Object.entries(MESSAGES)) {
  test(`worker: ${kind} from a private window is dropped before anything happens`, async () => {
    resetMockBrowser();
    const before = JSON.stringify(mockLocal.data);
    const traces: ReadTrace[] = [];
    setTraceSink((t) => traces.push(t));
    nativeSends = 0;
    tabCalls = 0;
    fetches = 0;
    const logs: unknown[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logs.push(args);
    try {
      assert.deepEqual(await send(message, PRIVATE), { kind: 'ACK' });
      await new Promise((resolve) => setTimeout(resolve, 30));
    } finally {
      console.log = log;
      setTraceSink(null);
    }
    assert.equal(JSON.stringify(mockLocal.data), before, 'nothing stored');
    assert.deepEqual(mockSession.data, {}, 'no token kept');
    assert.equal(traces.length, 0, 'no trace');
    assert.equal(nativeSends, 0, 'nothing sent to the Mac');
    assert.equal(fetches, 0, 'nothing fetched');
    assert.equal(tabCalls, 0, 'no tab asked');
    assert.equal(logs.length, 0, 'nothing logged');
  });
}

test('worker: the same reading from a normal tab is stored', async () => {
  resetMockBrowser();
  await send(MESSAGES.GEMINI_USAGE, { tab: { id: 3 }, url: 'https://gemini.google.com/app' });
  assert.ok(mockLocal.data['geminiConsumerSnapshot'], 'stored');
});

test('dropPrivateMessage: only content-script kinds, only from private tabs', () => {
  assert.equal(dropPrivateMessage('GEMINI_USAGE', { tab: { incognito: true } }), true);
  assert.equal(dropPrivateMessage('GEMINI_USAGE', { tab: { incognito: false } }), false);
  assert.equal(dropPrivateMessage('GEMINI_USAGE', {}), false);
  // Settings and popup messages aren't from a site's tab; never dropped by this rule.
  assert.equal(dropPrivateMessage('API_KEY_STATUS', { tab: { incognito: true } }), false);
  assert.equal(dropPrivateMessage('REFRESH_REQUESTED', { tab: { incognito: true } }), false);
});
