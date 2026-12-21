import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  allowedReadWord,
  askPageReadersToReadNow,
  mayStartPageReader,
  createPageReadWaiters,
  describePageReads,
  isPageReadRequest,
  isTopFrame,
  pageReadListener,
  PAGE_READER_TAB_PATTERNS,
  relayToBackground,
  sanitizeOutcome,
  settlePong,
  type PageReadDone,
  type PageReaderPong,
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
type Answer = 'done' | 'silent' | 'no-receiver' | 'empty-reply' | 'other-tab' | 'other-site';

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
  // The answering frame's URL: the tab's own site.
  const urlOf = (tabId: number): string =>
    Object.entries(byPattern).find(([, tabs]) => tabs.some((t) => t.id === tabId))?.[0].replace('*', 'app') ?? 'https://example.com/';
  const answer = (tabId: number, id: string, url = urlOf(tabId)) =>
    setTimeout(() => waiters.settle(tabId, url, { id, outcome: GEMINI_OUTCOME }), 1);
  const api: PageReaderTabsApi = {
    async query({ url }) {
      // Chrome and Edge always say whether a tab is private (isPrivateTab).
      const normal = (list: PageReaderTab[]) => list.map((t) => ({ incognito: false, ...t }));
      if (url === undefined) return normal(Object.values(byPattern).flat());
      queried.push(url);
      return normal(byPattern[url] ?? []);
    },
    async sendMessage(tabId, message) {
      sent.push({ tabId, message });
      const how = answers[tabId] ?? 'done';
      if (how === 'no-receiver') throw new Error('Could not establish connection. Receiving end does not exist.');
      if (message.kind === 'PAGE_READER_PING') {
        // A live copy answers at once; a silent tab has none.
        if (how === 'done' || how === 'empty-reply') setTimeout(() => settlePong(waiters, tabId, urlOf(tabId), { id: message.id, site: 'gemini' }), 1);
        return undefined;
      }
      if (how === 'done' || how === 'empty-reply') answer(tabId, message.id);
      if (how === 'other-tab') answer(tabId + 100, message.id);
      if (how === 'other-site') answer(tabId, message.id, 'https://evil.example/');
      return undefined;
    },
  };
  return { api, waiters, queried, sent, answers };
}

test('page readers: Refresh asks every open Gemini and Suno tab to read now, each with its own id', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }, { id: 2 }], [SUNO]: [{ id: 7 }] });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 1_000 });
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
  const summary = await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 1_000 });
  assert.deepEqual(summary.tabs, [{ pattern: GEMINI, tabId: 4, result: 'answered', outcome: GEMINI_OUTCOME }]);
});

test('page readers: an answer from another tab does not settle the ask', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 4 }] }, { 4: 'other-tab' });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 40 });
  assert.deepEqual(summary.tabs, [{ pattern: GEMINI, tabId: 4, result: 'timeout' }]);
});

test('page readers: no tab open → nothing is sent and it resolves straight away', async () => {
  const f = fakeTabs({});
  const started = Date.now();
  const summary = await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 5_000 });
  assert.deepEqual([summary.asked, summary.answered, summary.tabs], [0, 0, []]);
  assert.deepEqual(summary.queries.map((q) => q.found), [0, 0]);
  assert.equal(f.sent.length, 0);
  assert.ok(Date.now() - started < 1_000);
});

test('page readers: a tab that never answers is given up on after the timeout, without failing', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }], [SUNO]: [{ id: 2 }] }, { 1: 'silent' });
  const started = Date.now();
  const summary = await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 30 });
  assert.ok(Date.now() - started < 1_000, 'a dead tab must not hold the spinner');
  assert.deepEqual([summary.asked, summary.answered], [2, 1]);
  assert.deepEqual(summary.tabs.find((t) => t.tabId === 1), { pattern: GEMINI, tabId: 1, result: 'timeout' });
});

test('page readers: a tab with no listener (loaded before the extension) does not reject', async () => {
  const f = fakeTabs({ [SUNO]: [{ id: 3 }] }, { 3: 'no-receiver' });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 1_000 });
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
  const summary = await askPageReadersToReadNow(api, f.waiters, { timeoutMs: 1_000 });
  assert.deepEqual([summary.asked, summary.answered], [1, 1]);
  assert.deepEqual(summary.queries, [
    { pattern: GEMINI, found: 0, error: 'Error: boom', fallback: { total: 1, withUrl: 0 } },
    { pattern: SUNO, found: 1 },
  ]);
});

test('page readers: discarded and id-less tabs are not asked; private-window tabs are not even counted', async () => {
  const f = fakeTabs({
    [GEMINI]: [{ id: 1, incognito: true }, { id: 2, discarded: true }, {}, { id: 3 }],
  });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 1_000 });
  assert.deepEqual(f.sent.map((s) => s.tabId), [3]);
  assert.deepEqual([summary.asked, summary.answered], [1, 1]);
  assert.equal(summary.queries[0]?.found, 3, 'the private tab is left out of the count');
  assert.deepEqual(
    summary.tabs.filter((t) => t.result === 'skipped').map((t) => [t.tabId, t.result === 'skipped' && t.reason]),
    [[2, 'discarded'], [null, 'no-id']],
  );
  assert.ok(!describePageReads(summary).includes('incognito'));
});

test('page readers: a private tab returned by the URL query is not counted', async () => {
  const api = {
    async query({ url }: { url?: string }) {
      return url === undefined ? [] : [{ id: 1, incognito: true, url: 'https://gemini.google.com/app' }];
    },
    async sendMessage() {
      return undefined;
    },
  };
  const summary = await askPageReadersToReadNow(api, createPageReadWaiters(), { timeoutMs: 10, patterns: [GEMINI] });
  assert.deepEqual(summary.queries, [{ pattern: GEMINI, found: 0 }]);
  assert.deepEqual(summary.tabs, []);
});

test('page readers: patterns narrow the read to one site', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }], [SUNO]: [{ id: 2 }] });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 1_000, patterns: [SUNO] });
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

test('waiters: settle only the matching tab + id + site, once; a late answer is ignored', async () => {
  const w: PageReadWaiters = createPageReadWaiters();
  const url = 'https://gemini.google.com/app/123';
  const waiting = w.wait(5, 'x', 1_000, GEMINI);
  assert.equal(w.settle(6, url, { id: 'x', outcome: GEMINI_OUTCOME }), 'unknown-id');
  assert.equal(w.settle(5, url, { id: 'y', outcome: GEMINI_OUTCOME }), 'unknown-id');
  assert.equal(w.settle(undefined, url, { id: 'x', outcome: GEMINI_OUTCOME }), 'unknown-id');
  // The tab navigated to another site, or a frame of another site answered.
  assert.equal(w.settle(5, 'https://suno.com/', { id: 'x', outcome: GEMINI_OUTCOME }), 'wrong-site');
  assert.equal(w.settle(5, 'http://gemini.google.com/', { id: 'x', outcome: GEMINI_OUTCOME }), 'wrong-site');
  assert.equal(w.settle(5, url, { id: 'x', outcome: GEMINI_OUTCOME }), 'settled');
  assert.deepEqual(await waiting, GEMINI_OUTCOME);
  assert.equal(w.settle(5, url, { id: 'x', outcome: GEMINI_OUTCOME }), 'unknown-id');
  const timedOut = w.wait(5, 'z', 10, GEMINI);
  assert.equal(await timedOut, null);
  assert.equal(w.settle(5, url, { id: 'z', outcome: GEMINI_OUTCOME }), 'unknown-id');
});

test('waiters: Safari may send no URL at all; tab id + the random ask id still settle it', async () => {
  const w: PageReadWaiters = createPageReadWaiters();
  const waiting = w.wait(5, 'x', 1_000, SUNO);
  assert.equal(w.settle(5, undefined, { id: 'x', outcome: GEMINI_OUTCOME }), 'settled');
  assert.deepEqual(await waiting, GEMINI_OUTCOME);
});

test('page readers: an answer from another site in the asked tab does not settle the ask', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 4 }] }, { 4: 'other-site' });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 40 });
  assert.deepEqual(summary.tabs, [{ pattern: GEMINI, tabId: 4, result: 'timeout' }]);
});

// ── repairing a tab that doesn't answer (Safari) ─────────────────────────────

test('repair: a tab with no live copy (no ping answer) gets its scripts back and is asked to read', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }] }, { 1: 'silent' });
  const healed: number[] = [];
  const summary = await askPageReadersToReadNow(f.api, f.waiters, {
    timeoutMs: 30,
    heal: async (pattern, tabId) => {
      assert.equal(pattern, GEMINI);
      healed.push(tabId);
      f.answers[tabId] = 'done'; // the injected copy answers
      return { attached: 'all', detail: 'gemini-main ok, gemini-watch ok' };
    },
  });
  assert.deepEqual(healed, [1]);
  assert.deepEqual(
    f.sent.map((s) => (s.message as { kind: string }).kind),
    ['PAGE_READER_PING', 'PAGE_READ_NOW'],
    'pinged, repaired, then asked to read once',
  );
  assert.deepEqual(summary.tabs, [
    {
      pattern: GEMINI,
      tabId: 1,
      result: 'answered',
      outcome: GEMINI_OUTCOME,
      reattach: { before: 'no ping answer', attached: 'all', detail: 'gemini-main ok, gemini-watch ok' },
    },
  ]);
  assert.equal(summary.answered, 1);
  assert.equal(
    describePageReads(summary),
    'gemini.google.com: query 1 tab; tab 1: no ping answer; reattached (gemini-main ok, gemini-watch ok), then: ' +
      'consent yes, main answered, read http-400, relay skipped | suno.com: query 0 tabs',
  );
});

test('repair: a send with no receiver is repaired too; a failed injection is reported, not retried', async () => {
  const f = fakeTabs({ [SUNO]: [{ id: 2 }] }, { 2: 'no-receiver' });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, {
    timeoutMs: 30,
    heal: async () => ({ attached: 'none', detail: 'suno-watch failed (Error: Could not execute script on this tab.)' }),
  });
  assert.equal(f.sent.length, 1, 'only the ping: no read ask when nothing went in');
  assert.equal(
    describePageReads(summary),
    'gemini.google.com: query 0 tabs | suno.com: query 1 tab; tab 2: send-failed: Error: Could not establish connection. ' +
      'Receiving end does not exist.; reattach failed (suno-watch failed (Error: Could not execute script on this tab.))',
  );
});

test('repair: a partial injection is still asked again; a tab that answers is never repaired', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }, { id: 2 }] }, { 1: 'silent' });
  const healed: number[] = [];
  const summary = await askPageReadersToReadNow(f.api, f.waiters, {
    timeoutMs: 30,
    heal: async (_pattern, tabId) => {
      healed.push(tabId);
      return { attached: 'some', detail: 'gemini-main failed (TypeError: world), gemini-watch ok' };
    },
  });
  assert.deepEqual(healed, [1]);
  const tab1 = summary.tabs.find((t) => t.tabId === 1);
  assert.equal(tab1?.result, 'timeout');
  assert.match(describePageReads(summary), /tab 1: no ping answer; partly reattached \(gemini-main failed \(TypeError: world\), gemini-watch ok\), then: timeout/);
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
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }, { id: 2, incognito: true }, { id: 3, discarded: true }] });
  const line = describePageReads(await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 1_000 }));
  assert.equal(
    line,
    'gemini.google.com: query 2 tabs; tab 1: consent yes, main answered, read http-400, relay skipped; tab 3: skipped (discarded)' +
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
  const sent: (PageReadDone | PageReaderPong)[] = [];
  return { sent, send: async (done: PageReadDone | PageReaderPong) => void sent.push(done) };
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

test('page readers start only in the top frame of their own site (a tab can navigate before an injection)', () => {
  const top: { top: unknown; location: { hostname: string } } = { top: null, location: { hostname: 'suno.com' } };
  top.top = top;
  assert.equal(mayStartPageReader(top, 'suno.com'), true);
  assert.equal(mayStartPageReader(top, 'gemini.google.com'), false);
  assert.equal(mayStartPageReader({ top, location: { hostname: 'suno.com' } }, 'suno.com'), false, 'a sub-frame');
});

test('repair: an injection that hangs is given up on, so Refresh is bounded', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }] }, { 1: 'silent' });
  const started = Date.now();
  const summary = await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 20, heal: () => new Promise(() => undefined) });
  assert.ok(Date.now() - started < 2_500 + 3_000 + 500, 'background-tab ping + re-attach limit');
  assert.match(describePageReads(summary), /tab 1: no ping answer; reattach failed \(TimeoutError: re-attach took longer than 3000 ms\)/);
});

test('repair: a live but slow tab answers the ping, so it is never repaired, just timed out', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }] });
  // Its copy answers the ping at once but takes too long to read.
  const slow: PageReaderTabsApi = {
    query: f.api.query,
    async sendMessage(tabId, message) {
      if (message.kind === 'PAGE_READ_NOW') return undefined;
      return f.api.sendMessage(tabId, message);
    },
  };
  let healed = 0;
  const summary = await askPageReadersToReadNow(slow, f.waiters, { timeoutMs: 30, heal: async () => ((healed += 1), { attached: 'all', detail: 'x' }) });
  assert.equal(healed, 0);
  assert.deepEqual(summary.tabs, [{ pattern: GEMINI, tabId: 1, ping: 'answered', result: 'timeout' }]);
});

test('repair: a tab not loaded (restored at launch) or frozen is never injected into', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1, status: 'unloaded' }, { id: 2, frozen: true, status: 'complete' }] }, { 1: 'silent', 2: 'silent' });
  let healed = 0;
  const summary = await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 20, heal: async () => ((healed += 1), { attached: 'all', detail: 'x' }) });
  assert.equal(healed, 0);
  assert.match(describePageReads(summary), /tab 1: no ping answer; reattach failed \(tab not loaded\); tab 2: no ping answer; reattach failed \(tab frozen\)/);
});

test('page-read listener: only the current copy answers a ping, at once and without reading', async () => {
  const c = capture();
  let reads = 0;
  let current = true;
  const listener = pageReadListener('suno', async () => ((reads += 1), null), c.send, () => current);
  listener({ kind: 'PAGE_READER_PING', id: 'p1' });
  current = false;
  listener({ kind: 'PAGE_READER_PING', id: 'p2' });
  await tick();
  assert.equal(reads, 0);
  assert.deepEqual(c.sent, [{ kind: 'PAGE_READER_PONG', id: 'p1', site: 'suno' }]);
});

test('tabs (Chrome and Edge): an empty URL query is trusted, no listing of every tab', async () => {
  const asked: (string | undefined)[] = [];
  const api: PageReaderTabsApi = {
    query: async ({ url }) => (asked.push(url), []),
    sendMessage: async () => undefined,
  };
  const summary = await askPageReadersToReadNow(api, createPageReadWaiters(), { timeoutMs: 10, patterns: [SUNO] });
  assert.deepEqual(asked, [SUNO]);
  assert.equal(describePageReads(summary), 'suno.com: query 0 tabs');
});

test('waiters: only a read ask counts as waiting on a tab, never a liveness ping', () => {
  const w = createPageReadWaiters();
  void w.wait(5, 'ping-1', 1_000, GEMINI, 'ping');
  assert.equal(w.waitingOn(5), false, 'a reading arriving during a ping is the tab’s own, not an answer');
  void w.wait(5, 'read-1', 1_000, GEMINI);
  assert.equal(w.waitingOn(5), true);
  assert.equal(w.waitingOn(6), false);
  w.cancel(5, 'ping-1');
  w.cancel(5, 'read-1');
  assert.equal(w.waitingOn(5), false);
});

test('ping: a tab in the background (throttled) gets longer to answer than the one in view', async () => {
  const { pingTimeoutFor, PING_TIMEOUT_MS: fast, BACKGROUND_PING_TIMEOUT_MS: slow } = await import('./page-readers');
  assert.equal(pingTimeoutFor({ active: true }), fast);
  assert.equal(pingTimeoutFor({ audible: true }), fast);
  assert.equal(pingTimeoutFor({ active: false }), slow);
  assert.equal(pingTimeoutFor({}), slow);
  assert.ok(slow > fast);
});

// ── One-shot reads (one-shot.ts) ─────────────────────────────────────────────

test('one-shot (Safari): a silent tab is read once from the background, no injection, no second ask', async () => {
  const f = fakeTabs({ [SUNO]: [{ id: 2, active: true }] }, { 2: 'silent' });
  let healed = 0;
  const shots: number[] = [];
  const summary = await askPageReadersToReadNow(f.api, f.waiters, {
    timeoutMs: 30,
    patterns: [SUNO],
    heal: async () => ((healed += 1), { attached: 'all', detail: 'x' }),
    injectWatchers: false,
    oneShot: async (_p, tab) => (shots.push(tab.id), { read: 'ok', relay: 'ok' }),
  });
  assert.equal(healed, 0);
  assert.deepEqual(shots, [2]);
  assert.deepEqual(f.sent.map((s) => (s.message as { kind: string }).kind), ['PAGE_READER_PING'], 'only the ping went to the tab');
  assert.equal(summary.answered, 1);
  assert.equal(describePageReads(summary), 'suno.com: query 1 tab; tab 2: no ping answer; one-shot read ok, stored');
});

test('one-shot (Chrome, Edge): the fallback after an injected copy that still doesn’t answer', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1, active: true }] }, { 1: 'silent' });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, {
    timeoutMs: 30,
    patterns: [GEMINI],
    heal: async () => ({ attached: 'all', detail: 'gemini-main ok, gemini-watch ok' }),
    oneShot: async () => ({ read: 'no-tokens', relay: 'skipped' }),
  });
  assert.equal(
    describePageReads(summary),
    'gemini.google.com: query 1 tab; tab 1: no ping answer; reattach all (gemini-main ok, gemini-watch ok); one-shot read no-tokens, not stored',
  );
});

test('one-shot: a live copy (ping answered) is never read from the background', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1, active: true }] });
  let shots = 0;
  await askPageReadersToReadNow(f.api, f.waiters, { timeoutMs: 200, patterns: [GEMINI], oneShot: async () => ((shots += 1), { read: 'ok', relay: 'ok' }) });
  assert.equal(shots, 0);
});

test('one-shot: one that hangs is given up on (bounded), and a tab not loaded is never read', async () => {
  const f = fakeTabs({ [SUNO]: [{ id: 2, active: true }, { id: 3, active: true, status: 'loading' }] }, { 2: 'silent', 3: 'silent' });
  let shots = 0;
  const summary = await askPageReadersToReadNow(f.api, f.waiters, {
    timeoutMs: 30,
    patterns: [SUNO],
    injectWatchers: false,
    oneShotTimeoutMs: 30,
    oneShot: () => ((shots += 1), new Promise(() => undefined)),
  });
  assert.equal(shots, 1);
  assert.match(describePageReads(summary), /tab 2: no ping answer; one-shot read timeout \(TimeoutError: one-shot read took longer than 30 ms\), not stored; tab 3: no ping answer; reattach failed \(tab not loaded\)/);
});

// ── one one-shot per site and round (review item 6) ──────────────────────────

test('one-shot: three silent tabs of a site are one read (the tab in view first), the others say which tab was read', async () => {
  const f = fakeTabs(
    { [GEMINI]: [{ id: 1, lastAccessed: 10 }, { id: 2, active: true, lastAccessed: 5 }, { id: 3, lastAccessed: 20 }] },
    { 1: 'silent', 2: 'silent', 3: 'silent' },
  );
  const shots: number[] = [];
  const summary = await askPageReadersToReadNow(f.api, f.waiters, {
    timeoutMs: 20,
    patterns: [GEMINI],
    injectWatchers: false,
    oneShot: async (_p, tab) => (shots.push(tab.id), { read: 'ok', relay: 'ok' }),
  });
  assert.deepEqual(shots, [2]);
  const line = describePageReads(summary);
  assert.match(line, /tab 2: no ping answer; one-shot read ok, stored/);
  assert.match(line, /tab 1: no ping answer; read through tab 2/);
  assert.match(line, /tab 3: no ping answer; read through tab 2/);
});

test('one-shot: a failure of that tab (signed out there) tries the next tab, at most twice; a shared one stops', async () => {
  const f = fakeTabs({ [SUNO]: [{ id: 1, lastAccessed: 3 }, { id: 2, lastAccessed: 2 }, { id: 3, lastAccessed: 1 }] }, { 1: 'silent', 2: 'silent', 3: 'silent' });
  const shots: number[] = [];
  await askPageReadersToReadNow(f.api, f.waiters, {
    timeoutMs: 20,
    patterns: [SUNO],
    injectWatchers: false,
    oneShot: async (_p, tab) => (shots.push(tab.id), { read: 'no-token', relay: 'skipped' }),
  });
  assert.deepEqual(shots, [1, 2], 'most recently used first, then one more, then stop');
  const g = fakeTabs({ [SUNO]: [{ id: 1 }, { id: 2 }] }, { 1: 'silent', 2: 'silent' });
  const shared: number[] = [];
  await askPageReadersToReadNow(g.api, g.waiters, {
    timeoutMs: 20,
    patterns: [SUNO],
    injectWatchers: false,
    oneShot: async (_p, tab) => (shared.push(tab.id), { read: 'no-access', relay: 'skipped' }),
  });
  assert.equal(shared.length, 1, 'no site access is the same in every tab');
});

test('private tabs: a tab that doesn’t say whether it is private is never read (Chrome and Edge always say)', async () => {
  const shots: number[] = [];
  const waiters = createPageReadWaiters();
  const api: PageReaderTabsApi = { query: async () => [{ id: 4 }], sendMessage: async () => undefined };
  const summary = await askPageReadersToReadNow(api, waiters, { timeoutMs: 20, patterns: [GEMINI], oneShot: async (_p, t) => (shots.push(t.id), { read: 'ok', relay: 'ok' }) });
  assert.deepEqual(shots, []);
  assert.equal(summary.asked, 0);
});

test('a one-shot error that names the page has its URL dropped before any log line', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1, active: true }] }, { 1: 'silent' });
  const summary = await askPageReadersToReadNow(f.api, f.waiters, {
    timeoutMs: 20,
    patterns: [GEMINI],
    injectWatchers: false,
    oneShot: async () => ({
      read: 'cannot-run',
      relay: 'skipped',
      detail: 'Error: Cannot access https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fgemini.google.com&email=x@y.z',
    }),
  });
  const line = describePageReads(summary);
  assert.doesNotMatch(line, /accounts\.google|ServiceLogin|email|x@y/);
  assert.match(line, /one-shot read cannot-run \(Error: Cannot access url\)/);
  const { withoutUrls, errorLabel } = await import('./page-readers');
  assert.equal(withoutUrls('see example.com/path?q=1 and https://a.b/c'), 'see <url> and <url>');
  assert.equal(errorLabel(new Error('Missing host permission for the tab https://x.y/z?a=b')), 'Error: Missing host permission for the tab <url>');
});
