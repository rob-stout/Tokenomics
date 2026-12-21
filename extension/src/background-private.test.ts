// Must be imported before anything that imports the polyfill (storage.ts).
import { mockLocal, mockSession, resetMockBrowser } from './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import type { ExtensionResponse } from './messages';
import { setTraceSink, type ReadTrace } from './read-trace-core';
import { readdirSync, readFileSync } from 'node:fs';
import { dropPrivateMessage } from './private-windows';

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
  shortWindow: { label: 'Daily', utilization: 10, resetsAt: new Date(Date.now() + 3 * 3600_000).toISOString(), windowDurationSec: 86_400 },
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

/**
 * Every `kind: '…'` literal the content scripts can send, read from the source: so
 * a message kind added later is tested here without anyone listing it. It
 * includes window-only kinds (GO, READ_NOW …); the worker drops those too.
 */
function contentScriptKinds(): string[] {
  const kinds = new Set<string>();
  // The content scripts, and page-readers.ts, whose listener they run (it sends their answers).
  const files = readdirSync('src/content')
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => `src/content/${f}`)
    .concat('src/page-readers.ts');
  for (const file of files) {
    for (const m of readFileSync(file, 'utf8').matchAll(/kind: '([A-Z_]+)'/g)) kinds.add(m[1] as string);
  }
  return [...kinds].sort();
}

const KINDS = contentScriptKinds();

test('the content scripts send the kinds this test expects to find (the scan works)', () => {
  for (const kind of ['GEMINI_USAGE', 'SUNO_BILLING', 'PAGE_READ_DONE', 'PAGE_READER_PONG', 'TAB_PRIVACY_ASK', 'LEONARDO_TOKEN']) {
    assert.ok(KINDS.includes(kind), kind);
  }
});

for (const kind of KINDS) {
  const message = MESSAGES[kind] ?? { kind };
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

test('dropPrivateMessage: everything from a private site tab, never our own pages or normal tabs', () => {
  const own = 'chrome-extension://abc/';
  assert.equal(dropPrivateMessage({ tab: { incognito: true }, url: 'https://gemini.google.com/app' }, own), true);
  assert.equal(dropPrivateMessage({ tab: { incognito: true } }, own), true, 'no url: dropped');
  assert.equal(dropPrivateMessage({ tab: { incognito: false }, url: 'https://suno.com/' }, own), false);
  assert.equal(dropPrivateMessage({}, own), false, 'not from a tab (the popup)');
  // The options page opened in a private window is ours, not a site.
  assert.equal(dropPrivateMessage({ tab: { incognito: true }, url: `${own}options/index.html` }, own), false);
  assert.equal(dropPrivateMessage({ tab: { incognito: true }, url: 'https://x/' }, ''), true);
});

test('worker: a tab asking whether it is private gets "not private" only from a normal window', async () => {
  resetMockBrowser();
  assert.deepEqual(await send({ kind: 'TAB_PRIVACY_ASK' }, { tab: { id: 3, incognito: false }, url: 'https://suno.com/' }), {
    kind: 'TAB_PRIVACY',
    private: false,
  });
  assert.deepEqual(await send({ kind: 'TAB_PRIVACY_ASK' }, PRIVATE), { kind: 'ACK' }, 'dropped: read as private');
  assert.deepEqual(await send({ kind: 'TAB_PRIVACY_ASK' }, { url: 'https://suno.com/' }), { kind: 'TAB_PRIVACY', private: true });
});
