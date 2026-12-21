/**
 * The real suno-watch / gemini-watch bundles, run in fake pages: how copies
 * of them settle which one runs (page-copy.ts) and what a retired copy stops
 * doing. Each vm context stands in for one script world; copies in
 * different worlds share the page's `document`, as in a browser.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';

const bundles = new Map<string, string>();
async function bundle(entry: string): Promise<string> {
  if (!bundles.has(entry)) {
    const out = await build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      format: 'iife',
      logLevel: 'silent',
      define: { __DIAGNOSTICS__: 'true', __SAFARI_BUILD__: 'false', __BUILD_STAMP__: '""' },
    });
    bundles.set(entry, out.outputFiles[0]?.text ?? '');
  }
  return bundles.get(entry) ?? '';
}

type Msg = Record<string, unknown>;

/** The page's document: shared by every world in the tab. */
function makeDocument(): EventTarget & { cookie: string; visibilityState: string } {
  return Object.assign(new EventTarget(), { cookie: '__session=aa.bb.cc', visibilityState: 'hidden' });
}

/** One script world in the page: its own window, timers and extension API, the shared document. */
function world(document: ReturnType<typeof makeDocument>, hostname: string, now?: number, privateWindow = false) {
  const sent: Msg[] = [];
  const listeners = new Set<(m: unknown) => unknown>();
  const intervals = new Map<number, () => void>();
  const windowListeners = new Map<string, Set<(e: unknown) => void>>();
  let nextTimer = 1;
  let fetches = 0;
  const ctx: Record<string, unknown> = {
    document,
    location: { hostname },
    CustomEvent,
    EventTarget,
    URLSearchParams,
    AbortController,
    Response,
    console,
    setTimeout: () => nextTimer++,
    clearTimeout: () => undefined,
    setInterval: (fn: () => void) => {
      const id = nextTimer++;
      intervals.set(id, fn);
      return id;
    },
    clearInterval: (id: number) => void intervals.delete(id),
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type)?.add(fn);
    },
    removeEventListener: (type: string, fn: (e: unknown) => void) => void windowListeners.get(type)?.delete(fn),
    postMessage: (data: unknown) => {
      const source = runInNewContext('window', ctx);
      for (const fn of [...(windowListeners.get('message') ?? [])]) fn({ source, data });
    },
    fetch: async () => {
      fetches += 1;
      return new Response(JSON.stringify({ total_credits_left: 10, monthly_limit: 50 }));
    },
    chrome: { runtime: { id: 'test' } },
    browser: {
      // A content script in a private window sees this as true.
      extension: { inIncognitoContext: privateWindow },
      runtime: {
        id: 'test',
        sendMessage: async (m: Msg) => {
          sent.push(m);
          return { kind: 'ACK' };
        },
        onMessage: { addListener: (fn: (m: unknown) => unknown) => listeners.add(fn), removeListener: (fn: (m: unknown) => unknown) => listeners.delete(fn) },
      },
      storage: {
        local: { get: async () => ({ consent: { version: Number.MAX_SAFE_INTEGER, grantedAt: 1 } }) },
        onChanged: { addListener: () => undefined },
      },
    },
  };
  ctx.window = ctx;
  runInNewContext('window.top = window', ctx);
  if (now !== undefined) runInNewContext(`Date.now = () => ${now}`, ctx);
  return {
    ctx,
    sent,
    listeners,
    intervals,
    windowListeners,
    fetches: () => fetches,
    run: (code: string) => runInNewContext(code, ctx),
    deliver: (m: unknown) => [...listeners].forEach((fn) => fn(m)),
    statuses: () => sent.filter((m) => m.kind === 'PAGE_READER_STATUS').map((m) => m.status),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('suno-watch: a page with one copy reads, answers pings and never retires', async () => {
  const code = await bundle('src/content/suno-watch.ts');
  const doc = makeDocument();
  const only = world(doc, 'suno.com', 1_000);
  only.run(code);
  await settle();
  only.deliver({ kind: 'PAGE_READER_PING', id: 'p' });
  [...only.intervals.values()].forEach((fn) => fn());
  await settle();
  assert.deepEqual(only.statuses(), ['started']);
  assert.ok(only.sent.some((m) => m.kind === 'PAGE_READER_PONG' && m.id === 'p'));
  assert.equal(only.sent.filter((m) => m.kind === 'SUNO_BILLING').length, 2, 'the first read and the timer read');
});

test('suno-watch: an injected copy in another world takes over; the old copy clears its timer, visibility listener and answers nothing', async () => {
  const code = await bundle('src/content/suno-watch.ts');
  const doc = makeDocument();
  const old = world(doc, 'suno.com', 1_000);
  old.run(code);
  await settle();
  const fetchesBefore = old.fetches();
  const injected = world(doc, 'suno.com', 2_000);
  injected.run(code);
  await settle();
  assert.deepEqual(old.statuses(), ['started', 'retired']);
  assert.deepEqual(injected.statuses(), ['took over']);
  assert.equal(old.intervals.size, 0, 'timer cleared');
  assert.equal(old.listeners.size, 0, 'runtime listener removed');
  doc.visibilityState = 'visible';
  doc.dispatchEvent(new Event('visibilitychange'));
  old.deliver({ kind: 'PAGE_READ_NOW', id: 'r' });
  await settle();
  assert.equal(old.fetches(), fetchesBefore, 'no billing request from the old copy');
  assert.equal(old.sent.filter((m) => m.kind === 'PAGE_READ_DONE' || m.kind === 'PAGE_READER_PONG').length, 0);
  injected.deliver({ kind: 'PAGE_READER_PING', id: 'p2' });
  await settle();
  assert.ok(injected.sent.some((m) => m.kind === 'PAGE_READER_PONG' && m.id === 'p2'));
});

test('suno-watch: in the same world, a second copy also takes over', async () => {
  const code = await bundle('src/content/suno-watch.ts');
  const doc = makeDocument();
  const w = world(doc, 'suno.com', 1_000);
  w.run(code);
  runInNewContext('Date.now = () => 2000', w.ctx);
  w.run(code);
  await settle();
  assert.deepEqual(w.statuses(), ['started', 'retired', 'took over']);
  assert.equal(w.intervals.size, 1, 'one timer left');
});

test('suno-watch: an older copy that starts late retires at once and starts nothing', async () => {
  const code = await bundle('src/content/suno-watch.ts');
  const doc = makeDocument();
  const newer = world(doc, 'suno.com', 2_000);
  newer.run(code);
  const late = world(doc, 'suno.com', 1_000);
  late.run(code);
  await settle();
  assert.deepEqual(late.statuses(), ['retired']);
  assert.equal(late.intervals.size, 0);
  assert.equal(late.fetches(), 0);
  assert.deepEqual(newer.statuses(), ['started']);
});

test('suno-watch: does nothing on another site (a tab that navigated before an injection)', async () => {
  const w = world(makeDocument(), 'example.com', 1_000);
  w.run(await bundle('src/content/suno-watch.ts'));
  await settle();
  assert.equal(w.sent.length, 0);
  assert.equal(w.intervals.size, 0);
});

test('gemini-watch: the injected relay takes over; the old one relays nothing and answers no ping', async () => {
  const code = await bundle('src/content/gemini-watch.ts');
  const doc = makeDocument();
  const old = world(doc, 'gemini.google.com', 1_000);
  old.run(code);
  const injected = world(doc, 'gemini.google.com', 2_000);
  injected.run(code);
  await settle();
  assert.deepEqual(old.statuses(), ['started', 'retired']);
  assert.equal(old.listeners.size, 0);
  assert.equal(old.windowListeners.get('message')?.size ?? 0, 1, 'only its consent relay remains (it posts nothing on its own)');
  const usage = { tag: '__tokenomics_gemini_msg__', kind: 'GEMINI_USAGE', snapshot: { provider: 'geminiConsumer', capturedAt: 1 } };
  (old.ctx.postMessage as (d: unknown) => void)(usage);
  (injected.ctx.postMessage as (d: unknown) => void)(usage);
  await settle();
  assert.equal(old.sent.filter((m) => m.kind === 'GEMINI_USAGE').length, 0);
  assert.equal(injected.sent.filter((m) => m.kind === 'GEMINI_USAGE').length, 1);
  old.deliver({ kind: 'PAGE_READER_PING', id: 'p' });
  injected.deliver({ kind: 'PAGE_READER_PING', id: 'p' });
  await settle();
  assert.equal(old.sent.filter((m) => m.kind === 'PAGE_READER_PONG').length, 0);
  assert.equal(injected.sent.filter((m) => m.kind === 'PAGE_READER_PONG').length, 1);
});

// ── Private windows ──────────────────────────────────────────────

test('suno-watch: in a private window it never fetches or sends a reading, even when asked', async () => {
  const code = await bundle('src/content/suno-watch.ts');
  const tab = world(makeDocument(), 'suno.com', 1_000, true);
  tab.run(code);
  await settle();
  tab.deliver({ kind: 'PAGE_READ_NOW', id: 'r' });
  [...tab.intervals.values()].forEach((fn) => fn());
  await settle();
  assert.equal(tab.fetches(), 0, 'no billing request');
  assert.equal(tab.sent.filter((m) => m.kind === 'SUNO_BILLING').length, 0);
});

test('gemini-watch: in a private window it never relays a reading', async () => {
  const code = await bundle('src/content/gemini-watch.ts');
  const tab = world(makeDocument(), 'gemini.google.com', 1_000, true);
  tab.run(code);
  await settle();
  tab.deliver({ kind: 'PAGE_READ_NOW', id: 'r' });
  await settle();
  assert.equal(tab.sent.filter((m) => m.kind === 'GEMINI_USAGE').length, 0);
});
