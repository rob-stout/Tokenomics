import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  allowedReadWord,
  askPageReadersToReadNow,
  createPageReadWaiters,
  describePageReads,
  isPageReadRequest,
  isTopFrame,
  pageReadListener,
  PAGE_READER_TAB_PATTERNS,
  relayToBackground,
  sanitizeOutcome,
  type PageReadDone,
  type PageReaderTab,
  type PageReaderTabsApi,
  type PageReadWaiters,
} from './page-readers';

/**
 * How a fake tab handles PAGE_READ_NOW. `done`: its content script answers
 * with a PAGE_READ_DONE message; `silent`: delivered, never answered;
 * `no-receiver`: the send rejects; `empty-reply`: Safari's case, the send
 * resolves `undefined` straight away and the real answer follows as a message.
 */
type Answer = 'done' | 'silent' | 'no-receiver' | 'empty-reply' | 'other-tab';

const GEMINI_OUTCOME = {
  site: 'gemini',
  consent: true,
  mainWorld: 'answered',
  read: 'http-400',
  relay: 'skipped',
} as const;

const GEMINI = 'https://gemini.google.com/*';
const SUNO = 'https://suno.com/*';

function fakeTabs(byPattern: Record<string, PageReaderTab[]>, answers: Record<number, Answer> = {}) {
  const waiters = createPageReadWaiters();
  const queried: string[] = [];
  const sent: { tabId: number; message: unknown }[] = [];
  const answer = (tabId: number, id: string) =>
    setTimeout(() => waiters.settle(tabId, { id, outcome: GEMINI_OUTCOME }), 1);
  const api: PageReaderTabsApi = {
    async query({ url }) {
      queried.push(url);
      return byPattern[url] ?? [];
    },
    async sendMessage(tabId, message) {
      sent.push({ tabId, message });
      const how = answers[tabId] ?? 'done';
      if (how === 'no-receiver') throw new Error('Could not establish connection. Receiving end does not exist.');
      if (how === 'done' || how === 'empty-reply') answer(tabId, message.id);
      if (how === 'other-tab') answer(tabId + 100, message.id);
      return undefined;
    },
  };
  return { api, waiters, queried, sent };
}

test('page readers: Refresh asks every open Gemini and Suno tab to read now, each with its own id', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }, { id: 2 }], [SUNO]: [{ id: 7 }] });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, 1_000);
  assert.deepEqual([...f.queried].sort(), [...PAGE_READER_TAB_PATTERNS].sort());
  assert.deepEqual(f.sent.map((s) => s.tabId).sort(), [1, 2, 7]);
  const ids = f.sent.map((s) => (s.message as { id: string }).id);
  assert.equal(new Set(ids).size, 3);
  for (const s of f.sent) assert.equal((s.message as { kind: string }).kind, 'PAGE_READ_NOW');
  assert.deepEqual([summary.asked, summary.answered], [3, 3]);
  assert.deepEqual(summary.queries, [
    { pattern: GEMINI, found: 2 },
    { pattern: SUNO, found: 1 },
  ]);
  for (const t of summary.tabs) assert.deepEqual(t.result === 'answered' && t.outcome, GEMINI_OUTCOME);
});

test('page readers: the answer comes from the PAGE_READ_DONE message, not the send reply (Safari answered undefined)', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 4 }] }, { 4: 'empty-reply' });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, 1_000);
  assert.deepEqual(summary.tabs, [{ pattern: GEMINI, tabId: 4, result: 'answered', outcome: GEMINI_OUTCOME }]);
});

test('page readers: an answer from another tab does not settle the ask', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 4 }] }, { 4: 'other-tab' });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, 40);
  assert.deepEqual(summary.tabs, [{ pattern: GEMINI, tabId: 4, result: 'timeout' }]);
});

test('page readers: no tab open → nothing is sent and it resolves straight away', async () => {
  const f = fakeTabs({});
  const started = Date.now();
  const summary = await askPageReadersToReadNow(f.api, f.waiters, 5_000);
  assert.deepEqual([summary.asked, summary.answered, summary.tabs], [0, 0, []]);
  assert.deepEqual(summary.queries.map((q) => q.found), [0, 0]);
  assert.equal(f.sent.length, 0);
  assert.ok(Date.now() - started < 1_000);
});

test('page readers: a tab that never answers is given up on after the timeout, without failing', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }], [SUNO]: [{ id: 2 }] }, { 1: 'silent' });
  const started = Date.now();
  const summary = await askPageReadersToReadNow(f.api, f.waiters, 30);
  assert.ok(Date.now() - started < 1_000, 'a dead tab must not hold the spinner');
  assert.deepEqual([summary.asked, summary.answered], [2, 1]);
  assert.deepEqual(summary.tabs.find((t) => t.tabId === 1), { pattern: GEMINI, tabId: 1, result: 'timeout' });
});

test('page readers: a tab with no listener (loaded before the extension) does not reject', async () => {
  const f = fakeTabs({ [SUNO]: [{ id: 3 }] }, { 3: 'no-receiver' });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, 1_000);
  assert.deepEqual([summary.asked, summary.answered], [1, 0]);
  assert.deepEqual(summary.tabs, [
    { pattern: SUNO, tabId: 3, result: 'send-failed', error: 'Error: Could not establish connection. Receiving end does not exist.' },
  ]);
});

test('page readers: a failing tabs.query does not reject or stop the other site', async () => {
  const f = fakeTabs({ [SUNO]: [{ id: 4 }] });
  const api: PageReaderTabsApi = {
    query: (q) => (q.url === GEMINI ? Promise.reject(new Error('boom')) : f.api.query(q)),
    sendMessage: f.api.sendMessage,
  };
  const summary = await askPageReadersToReadNow(api, f.waiters, 1_000);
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
  const summary = await askPageReadersToReadNow(f.api, f.waiters, 1_000);
  assert.deepEqual(f.sent.map((s) => s.tabId), [3]);
  assert.deepEqual([summary.asked, summary.answered], [1, 1]);
  assert.deepEqual(
    summary.tabs.filter((t) => t.result === 'skipped').map((t) => [t.tabId, t.result === 'skipped' && t.reason]),
    [[1, 'incognito'], [2, 'discarded'], [null, 'no-id']],
  );
});

test('page readers: patterns narrow the read to one site', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }], [SUNO]: [{ id: 2 }] });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, 1_000, [SUNO]);
  assert.deepEqual(f.queried, [SUNO]);
  assert.deepEqual(f.sent.map((s) => s.tabId), [2]);
  assert.equal(summary.queries.length, 1);
});

test('page readers: only PAGE_READ_NOW with an id is treated as a read request', () => {
  assert.equal(isPageReadRequest({ kind: 'PAGE_READ_NOW', id: 'a' }), true);
  assert.equal(isPageReadRequest({ kind: 'PAGE_READ_NOW' }), false);
  assert.equal(isPageReadRequest({ kind: 'REFRESH_REQUESTED' }), false);
  assert.equal(isPageReadRequest(null), false);
  assert.equal(isPageReadRequest(undefined), false);
  assert.equal(isPageReadRequest('PAGE_READ_NOW'), false);
});

// ── waiters ──────────────────────────────────────────────────────────────────

test('waiters: settle only the matching tab + id, once; a late answer is ignored', async () => {
  const w: PageReadWaiters = createPageReadWaiters();
  const waiting = w.wait(5, 'x', 1_000);
  assert.equal(w.settle(6, { id: 'x', outcome: GEMINI_OUTCOME }), false);
  assert.equal(w.settle(5, { id: 'y', outcome: GEMINI_OUTCOME }), false);
  assert.equal(w.settle(undefined, { id: 'x', outcome: GEMINI_OUTCOME }), false);
  assert.equal(w.settle(5, { id: 'x', outcome: GEMINI_OUTCOME }), true);
  assert.deepEqual(await waiting, GEMINI_OUTCOME);
  assert.equal(w.settle(5, { id: 'x', outcome: GEMINI_OUTCOME }), false);
  const timedOut = w.wait(5, 'z', 10);
  assert.equal(await timedOut, null);
  assert.equal(w.settle(5, { id: 'z', outcome: GEMINI_OUTCOME }), false);
});

// ── page-controlled text never reaches a log line ────────────────────────────

test('read words: only the known statuses pass; anything else is `invalid`', () => {
  for (const ok of ['ok', 'gated', 'no-tokens', 'network-error', 'no-rpc-entry', 'parse-empty', 'script-error', 'http-400', 'http-503']) {
    assert.equal(allowedReadWord(ok), ok);
  }
  for (const bad of ['http-4000', 'http-abc', 'OK', 'ok ', 'my-account@example.com', '', 42, null, undefined]) {
    assert.equal(allowedReadWord(bad), 'invalid');
  }
});

test('outcomes from a message are rebuilt from known words and capped labels', () => {
  assert.deepEqual(
    sanitizeOutcome({
      site: 'suno',
      consent: 'yes',
      read: 'secret-token',
      relay: 'maybe',
      mainWorld: 'answered',
      relayError: `Error: ${'x'.repeat(300)}<script>`,
      extra: 'dropped',
    }),
    {
      site: 'suno',
      consent: null,
      read: 'invalid',
      relay: 'skipped',
      mainWorld: 'answered',
      relayError: `Error: ${'x'.repeat(113)}`,
    },
  );
  assert.deepEqual(sanitizeOutcome(undefined), { site: 'gemini', consent: null, read: 'invalid', relay: 'skipped' });
});

// ── self-test lines ──────────────────────────────────────────────────────────

test('page readers: the self-test line names each site, its tab count and each hop', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }, { id: 2, incognito: true }] });
  const line = describePageReads(await askPageReadersToReadNow(f.api, f.waiters, 1_000));
  assert.equal(
    line,
    'gemini.google.com: query 2 tabs; tab 1: consent yes, main answered, read http-400, relay skipped; tab 2: skipped (incognito)' +
      ' | suno.com: query 0 tabs',
  );
  assert.equal(
    describePageReads({
      asked: 2,
      answered: 1,
      queries: [{ pattern: GEMINI, found: 0, error: 'TypeError: nope' }, { pattern: SUNO, found: 2 }],
      tabs: [
        { pattern: SUNO, tabId: 3, result: 'timeout' },
        {
          pattern: SUNO,
          tabId: 9,
          result: 'answered',
          outcome: { site: 'suno', consent: null, read: 'script-error', relay: 'failed', relayError: 'Error: no receiver', error: 'TypeError: x' },
        },
      ],
    }),
    'gemini.google.com: query threw TypeError: nope | suno.com: query 2 tabs; tab 3: timeout; ' +
      'tab 9: consent ?, read script-error (TypeError: x), relay failed (Error: no receiver)',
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

// ── the content scripts' listener ────────────────────────────────────────────

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function capture() {
  const sent: PageReadDone[] = [];
  return { sent, send: async (done: PageReadDone) => void sent.push(done) };
}

test('page-read listener: reacts to PAGE_READ_NOW only and never claims a reply', async () => {
  let reads = 0;
  const c = capture();
  const listener = pageReadListener('suno', async () => {
    reads += 1;
    return { consent: true, read: 'ok', relay: 'ok' };
  }, c.send);
  for (const other of [{ kind: 'REFRESH_REQUESTED' }, { kind: 'GEMINI_USAGE' }, { kind: 'PAGE_READ_NOW' }, null, 'PAGE_READ_NOW']) {
    assert.equal(listener(other), undefined);
  }
  assert.equal(listener({ kind: 'PAGE_READ_NOW', id: 'r1' }), undefined, 'the answer is a message, not a reply');
  await tick();
  assert.equal(reads, 1);
  assert.deepEqual(c.sent, [
    { kind: 'PAGE_READ_DONE', id: 'r1', outcome: { consent: true, read: 'ok', relay: 'ok', site: 'suno' } },
  ]);
});

test('page-read listener: a read that throws or rejects still answers, naming the error', async () => {
  const c = capture();
  pageReadListener('gemini', () => Promise.reject(new TypeError('boom')), c.send)({ kind: 'PAGE_READ_NOW', id: 'a' });
  pageReadListener('suno', () => {
    throw new Error('sync');
  }, c.send)({ kind: 'PAGE_READ_NOW', id: 'b' });
  await tick();
  assert.deepEqual([...c.sent].sort((x, y) => x.id.localeCompare(y.id)), [
    { kind: 'PAGE_READ_DONE', id: 'a', outcome: { site: 'gemini', consent: null, read: 'script-error', relay: 'skipped', error: 'TypeError: boom' } },
    { kind: 'PAGE_READ_DONE', id: 'b', outcome: { site: 'suno', consent: null, read: 'script-error', relay: 'skipped', error: 'Error: sync' } },
  ]);
});

test('page-read listener: a failing answer send stays inside the page', async () => {
  const listener = pageReadListener('suno', async () => ({ consent: true, read: 'ok', relay: 'ok' }), () =>
    Promise.reject(new Error('no background')),
  );
  listener({ kind: 'PAGE_READ_NOW', id: 'x' });
  await tick(); // an unhandled rejection would fail the run
});

test('page readers stay idle in sub-frames', () => {
  const top: { top: unknown } = { top: null };
  top.top = top;
  assert.equal(isTopFrame(top), true);
  assert.equal(isTopFrame({ top }), false);
});
