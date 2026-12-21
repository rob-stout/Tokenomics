import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  askPageReadersToReadNow,
  describePageReads,
  isPageReadRequest,
  isTopFrame,
  pageReadListener,
  relayToBackground,
  PAGE_READER_TAB_PATTERNS,
  type PageReaderTab,
  type PageReaderTabsApi,
} from './page-readers';

type Answer = 'done' | 'never' | 'no-receiver' | 'no-reply';

const GEMINI_OUTCOME = {
  site: 'gemini',
  consent: true,
  mainWorld: 'answered',
  read: 'http-400',
  relay: 'skipped',
} as const;

/** Tabs per URL pattern; each tab id answers as told (default: done). */
function fakeTabs(byPattern: Record<string, PageReaderTab[]>, answers: Record<number, Answer> = {}) {
  const queried: string[] = [];
  const sent: { tabId: number; message: unknown }[] = [];
  const api: PageReaderTabsApi = {
    async query({ url }) {
      queried.push(url);
      return byPattern[url] ?? [];
    },
    sendMessage(tabId, message) {
      sent.push({ tabId, message });
      const answer = answers[tabId] ?? 'done';
      if (answer === 'never') return new Promise(() => undefined);
      if (answer === 'no-receiver') {
        return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
      }
      if (answer === 'no-reply') return Promise.resolve(undefined);
      return Promise.resolve({ kind: 'PAGE_READ_DONE', outcome: GEMINI_OUTCOME });
    },
  };
  return { api, queried, sent };
}

const GEMINI = 'https://gemini.google.com/*';
const SUNO = 'https://suno.com/*';

test('page readers: Refresh asks every open Gemini and Suno tab to read now', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }, { id: 2 }], [SUNO]: [{ id: 7 }] });
  const summary = await askPageReadersToReadNow(f.api, 1_000);
  assert.deepEqual([...f.queried].sort(), [...PAGE_READER_TAB_PATTERNS].sort());
  assert.deepEqual(f.sent.map((s) => s.tabId).sort(), [1, 2, 7]);
  for (const s of f.sent) assert.deepEqual(s.message, { kind: 'PAGE_READ_NOW' });
  assert.equal(summary.asked, 3);
  assert.equal(summary.answered, 3);
  assert.deepEqual(summary.queries, [
    { pattern: GEMINI, found: 2 },
    { pattern: SUNO, found: 1 },
  ]);
  assert.deepEqual(
    summary.tabs.map((t) => [t.tabId, t.result, t.result === 'answered' ? t.outcome : null]),
    [
      [1, 'answered', GEMINI_OUTCOME],
      [2, 'answered', GEMINI_OUTCOME],
      [7, 'answered', GEMINI_OUTCOME],
    ],
  );
});

test('page readers: no tab open → nothing is sent and it resolves straight away', async () => {
  const f = fakeTabs({});
  const started = Date.now();
  const summary = await askPageReadersToReadNow(f.api, 5_000);
  assert.deepEqual([summary.asked, summary.answered, summary.tabs], [0, 0, []]);
  assert.deepEqual(summary.queries.map((q) => q.found), [0, 0]);
  assert.equal(f.sent.length, 0);
  assert.ok(Date.now() - started < 1_000);
});

test('page readers: a tab that never answers is given up on after the timeout, without failing', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }], [SUNO]: [{ id: 2 }] }, { 1: 'never' });
  const started = Date.now();
  const summary = await askPageReadersToReadNow(f.api, 30);
  assert.ok(Date.now() - started < 1_000, 'a dead tab must not hold the spinner');
  assert.deepEqual([summary.asked, summary.answered], [2, 1]);
  assert.deepEqual(summary.tabs.find((t) => t.tabId === 1), { pattern: GEMINI, tabId: 1, result: 'timeout' });
});

test('page readers: a tab with no listener (loaded before the extension) does not reject', async () => {
  const f = fakeTabs({ [SUNO]: [{ id: 3 }] }, { 3: 'no-receiver' });
  const summary = await askPageReadersToReadNow(f.api, 1_000);
  assert.deepEqual([summary.asked, summary.answered], [1, 0]);
  assert.deepEqual(summary.tabs, [
    { pattern: SUNO, tabId: 3, result: 'send-failed', error: 'Error: Could not establish connection. Receiving end does not exist.' },
  ]);
});

test('page readers: a tab that replies without PAGE_READ_DONE is reported, not counted as answered', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 5 }] }, { 5: 'no-reply' });
  const summary = await askPageReadersToReadNow(f.api, 1_000);
  assert.deepEqual(summary.tabs, [
    { pattern: GEMINI, tabId: 5, result: 'send-failed', error: 'no PAGE_READ_DONE reply (got undefined)' },
  ]);
  assert.equal(summary.answered, 0);
});

test('page readers: a failing tabs.query does not reject or stop the other site', async () => {
  const f = fakeTabs({ [SUNO]: [{ id: 4 }] });
  const api: PageReaderTabsApi = {
    query: (q) => (q.url === GEMINI ? Promise.reject(new Error('boom')) : f.api.query(q)),
    sendMessage: f.api.sendMessage,
  };
  const summary = await askPageReadersToReadNow(api, 1_000);
  assert.deepEqual([summary.asked, summary.answered], [1, 1]);
  assert.deepEqual(summary.queries, [
    { pattern: GEMINI, found: 0, error: 'Error: boom' },
    { pattern: SUNO, found: 1 },
  ]);
});

test('page readers: private-window, discarded and id-less tabs are not asked', async () => {
  const f = fakeTabs({
    [GEMINI]: [{ id: 1, incognito: true }, { id: 2, discarded: true }, {}, { id: 3 }],
  });
  const summary = await askPageReadersToReadNow(f.api, 1_000);
  assert.deepEqual(f.sent.map((s) => s.tabId), [3]);
  assert.deepEqual([summary.asked, summary.answered], [1, 1]);
  assert.deepEqual(
    summary.tabs.filter((t) => t.result === 'skipped').map((t) => [t.tabId, t.result === 'skipped' && t.reason]),
    [[1, 'incognito'], [2, 'discarded'], [null, 'no-id']],
  );
});

test('page readers: patterns narrow the read to one site', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }], [SUNO]: [{ id: 2 }] });
  const summary = await askPageReadersToReadNow(f.api, 1_000, [SUNO]);
  assert.deepEqual(f.queried, [SUNO]);
  assert.deepEqual(f.sent.map((s) => s.tabId), [2]);
  assert.equal(summary.queries.length, 1);
});

test('page readers: the self-test line names each site, its tab count and each hop', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }, { id: 2, incognito: true }] }, { 1: 'done' });
  const line = describePageReads(await askPageReadersToReadNow(f.api, 1_000));
  assert.equal(
    line,
    'gemini.google.com: query 2 tabs; tab 1: consent yes, main answered, read http-400, relay skipped; tab 2: skipped (incognito)' +
      ' | suno.com: query 0 tabs',
  );
  assert.equal(
    describePageReads({
      asked: 1,
      answered: 1,
      queries: [{ pattern: SUNO, found: 1 }],
      tabs: [{
        pattern: SUNO,
        tabId: 9,
        result: 'answered',
        outcome: { site: 'suno', consent: true, read: 'ok', relay: 'failed', relayError: 'Error: no receiver' },
      }],
    }),
    'suno.com: query 1 tab; tab 9: consent yes, read ok, relay failed (Error: no receiver)',
  );
  assert.equal(
    describePageReads({
      asked: 2,
      answered: 0,
      queries: [{ pattern: GEMINI, found: 0, error: 'TypeError: nope' }, { pattern: SUNO, found: 2 }],
      tabs: [
        { pattern: SUNO, tabId: 3, result: 'timeout' },
        { pattern: SUNO, tabId: 4, result: 'answered', outcome: null },
      ],
    }),
    'gemini.google.com: query threw TypeError: nope | suno.com: query 2 tabs; tab 3: timeout; tab 4: answered without an outcome (older content script?)',
  );
});

test('relay to background: ok, failed with the error label, or timeout; never rejects', async () => {
  assert.deepEqual(await relayToBackground(async () => ({ kind: 'ACK' }), 1_000), { relay: 'ok' });
  assert.deepEqual(
    await relayToBackground(() => Promise.reject(new Error('Could not establish connection.\nmore')), 1_000),
    { relay: 'failed', relayError: 'Error: Could not establish connection.' },
  );
  assert.deepEqual(await relayToBackground(() => new Promise(() => undefined), 20), { relay: 'timeout' });
  assert.deepEqual(
    await relayToBackground(() => {
      throw new TypeError('sync throw');
    }, 1_000),
    { relay: 'failed', relayError: 'TypeError: sync throw' },
  );
});

test('page readers: only PAGE_READ_NOW is treated as a read request', () => {
  assert.equal(isPageReadRequest({ kind: 'PAGE_READ_NOW' }), true);
  assert.equal(isPageReadRequest({ kind: 'REFRESH_REQUESTED' }), false);
  assert.equal(isPageReadRequest(null), false);
  assert.equal(isPageReadRequest(undefined), false);
  assert.equal(isPageReadRequest('PAGE_READ_NOW'), false);
});

// ── the content scripts' listener ────────────────────────────────────────────

test('page-read listener: answers only PAGE_READ_NOW, so it never claims another message', () => {
  let reads = 0;
  const listener = pageReadListener('suno', async () => {
    reads += 1;
    return { consent: true, read: 'ok', relay: 'ok' };
  });
  for (const other of [{ kind: 'REFRESH_REQUESTED' }, { kind: 'GEMINI_USAGE' }, null, undefined, 'PAGE_READ_NOW']) {
    assert.equal(listener(other), undefined);
  }
  assert.equal(reads, 0);
});

test('page-read listener: a read that throws or rejects still answers PAGE_READ_DONE naming the error', async () => {
  // Safari turned a rejected reply into a bare `undefined` at the background.
  const rejecting = pageReadListener('gemini', () => Promise.reject(new TypeError('crypto.randomUUID is not a function')));
  assert.deepEqual(await rejecting({ kind: 'PAGE_READ_NOW' }), {
    kind: 'PAGE_READ_DONE',
    outcome: {
      site: 'gemini',
      consent: null,
      read: 'script-error',
      relay: 'skipped',
      error: 'TypeError: crypto.randomUUID is not a function',
    },
  });
  const throwing = pageReadListener('suno', () => {
    throw new Error('sync');
  });
  assert.equal((await throwing({ kind: 'PAGE_READ_NOW' }))?.outcome?.error, 'Error: sync');
  assert.equal(
    describePageReads({
      asked: 1,
      answered: 1,
      queries: [{ pattern: GEMINI, found: 1 }],
      tabs: [{ pattern: GEMINI, tabId: 1, result: 'answered', outcome: (await rejecting({ kind: 'PAGE_READ_NOW' }))?.outcome ?? null }],
    }),
    'gemini.google.com: query 1 tab; tab 1: consent ?, read script-error (TypeError: crypto.randomUUID is not a function), relay skipped',
  );
});

test('page-read listener: a good read answers with its outcome and the site', async () => {
  const listener = pageReadListener('gemini', async () => ({ consent: true, mainWorld: 'answered', read: 'ok', relay: 'ok' }));
  assert.deepEqual(await listener({ kind: 'PAGE_READ_NOW' }), {
    kind: 'PAGE_READ_DONE',
    outcome: { consent: true, mainWorld: 'answered', read: 'ok', relay: 'ok', site: 'gemini' },
  });
});

test('page readers stay idle in sub-frames', () => {
  const top: { top: unknown } = { top: null };
  top.top = top;
  assert.equal(isTopFrame(top), true);
  assert.equal(isTopFrame({ top }), false);
});
