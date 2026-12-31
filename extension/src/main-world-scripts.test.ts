/**
 * Safari 17 fallback: the Safari build registers the MAIN-world scripts at
 * runtime instead of declaring them in the manifest (main-world-scripts.ts).
 */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import type { Scripting } from 'webextension-polyfill';

import manifest from './manifest.json';
import { registerMainWorldScripts, toRegisteredScripts } from './main-world-scripts';
import { mapToSnapshot } from './gemini';

// ── route selection ──────────────────────────────────────────────────────────

test('Safari route: exactly the manifest MAIN-world entries are registered, as MAIN', () => {
  const scripts = toRegisteredScripts(manifest.content_scripts);
  assert.deepEqual(scripts, [
    {
      id: 'gemini-main',
      matches: ['https://gemini.google.com/*'],
      js: ['content/gemini-main.js'],
      runAt: 'document_start',
      world: 'MAIN',
      persistAcrossSessions: true,
    },
    {
      id: 'leonardo-main',
      matches: ['https://app.leonardo.ai/*'],
      js: ['content/leonardo-main.js'],
      runAt: 'document_start',
      world: 'MAIN',
      persistAcrossSessions: true,
    },
  ]);
});

test('Safari route: the ISOLATED relays are not registered (they stay in the manifest)', () => {
  const ids = toRegisteredScripts(manifest.content_scripts).map((s) => s.id);
  assert.ok(!ids.includes('gemini-watch'));
  assert.ok(!ids.includes('leonardo-watch'));
  assert.deepEqual(toRegisteredScripts([{ matches: ['https://x/*'], js: ['a.js'] }]), []);
});

// ── already-registered handling ──────────────────────────────────────────────

function fakeScripting(initial: Scripting.RegisteredContentScript[] = []) {
  const store = new Map(initial.map((s) => [s.id, s]));
  const calls = { register: [] as string[][], update: [] as string[][] };
  let beforeRegister: (() => void) | null = null;
  const api = {
    async getRegisteredContentScripts() {
      return [...store.values()];
    },
    async registerContentScripts(scripts: Scripting.RegisteredContentScript[]) {
      beforeRegister?.();
      calls.register.push(scripts.map((s) => s.id));
      for (const s of scripts) {
        if (store.has(s.id)) throw new Error(`Duplicate script ID '${s.id}'`);
      }
      for (const s of scripts) store.set(s.id, s);
    },
    async updateContentScripts(scripts: Scripting.RegisteredContentScript[]) {
      calls.update.push(scripts.map((s) => s.id));
      for (const s of scripts) store.set(s.id, s);
    },
  };
  return { api, store, calls, raceWith: (fn: () => void) => (beforeRegister = fn) };
}

const SCRIPTS = toRegisteredScripts(manifest.content_scripts);

test('first start registers both scripts', async () => {
  const f = fakeScripting();
  await registerMainWorldScripts(SCRIPTS, f.api);
  assert.deepEqual(f.calls.register, [['gemini-main', 'leonardo-main']]);
  assert.deepEqual(f.calls.update, []);
});

test('a worker or browser restart (already registered) registers nothing and does not throw', async () => {
  const f = fakeScripting(SCRIPTS);
  await registerMainWorldScripts(SCRIPTS, f.api);
  await registerMainWorldScripts(SCRIPTS, f.api);
  assert.deepEqual(f.calls.register, []);
  assert.deepEqual(f.calls.update, [], 'unchanged definitions are left alone');
});

test('Safari reporting world as "main" (lower case) is not a changed definition', async () => {
  const f = fakeScripting(SCRIPTS);
  // WebKit's getRegisteredContentScripts() returns world in lower case, which
  // the polyfill's types don't allow.
  const get = f.api.getRegisteredContentScripts;
  f.api.getRegisteredContentScripts = async () =>
    (await get()).map((s) => ({ ...s, world: 'main' }) as unknown as Scripting.RegisteredContentScript);
  await registerMainWorldScripts(SCRIPTS, f.api);
  await registerMainWorldScripts(SCRIPTS, f.api);
  await registerMainWorldScripts(SCRIPTS, f.api);
  assert.deepEqual(f.calls.update, []);
  assert.deepEqual(f.calls.register, []);
});

test('an extension update with a changed definition updates it in place', async () => {
  const old = { ...SCRIPTS[0], matches: ['https://old.example/*'] };
  const f = fakeScripting([old]);
  await registerMainWorldScripts(SCRIPTS, f.api);
  assert.deepEqual(f.calls.update, [['gemini-main']]);
  assert.deepEqual(f.calls.register, [['leonardo-main']]);
  assert.deepEqual(f.store.get('gemini-main')?.matches, ['https://gemini.google.com/*']);
});

test('a racing worker wake that registered first is not an error', async () => {
  const f = fakeScripting();
  f.raceWith(() => {
    for (const s of SCRIPTS) f.store.set(s.id, s);
  });
  await registerMainWorldScripts(SCRIPTS, f.api);
  assert.equal(f.store.size, 2);
});

test('a real registration failure is still reported', async () => {
  const f = fakeScripting();
  f.api.registerContentScripts = async () => {
    throw new Error('boom');
  };
  await assert.rejects(registerMainWorldScripts(SCRIPTS, f.api), /boom/);
});

// ── the MAIN scripts themselves: no double run, consent still gates ──────────

async function bundle(entry: string): Promise<string> {
  const out = await build({ entryPoints: [entry], bundle: true, write: false, format: 'iife', logLevel: 'silent', define: { __DIAGNOSTICS__: 'false' } });
  return out.outputFiles[0].text;
}

/** A page window just big enough for the MAIN scripts; messages are delivered by hand. */
function fakePage(extra: Record<string, unknown> = {}, hostname = 'gemini.google.com') {
  const listeners: ((e: unknown) => void)[] = [];
  const posted: Record<string, unknown>[] = [];
  const fetches: string[] = [];
  const intervals: (() => void)[] = [];
  const page: Record<string, unknown> = {
    URLSearchParams,
    Headers,
    Request,
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      if (type === 'message') listeners.push(fn);
    },
    postMessage: (data: Record<string, unknown>) => posted.push(data),
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    AbortController,
    setInterval: (fn: () => void) => intervals.push(fn),
    clearInterval: () => undefined,
    fetch: async (input: unknown) => {
      fetches.push(String(input instanceof Request ? input.url : input));
      return new Response('');
    },
    location: { hostname },
    // The page's document: copies settle which one runs with events on it (page-copy.ts).
    document: new EventTarget(),
    CustomEvent,
    ...extra,
  };
  page.window = page;
  // The top frame: `window.top === window` inside the vm.
  runInNewContext('window.top = window', page);
  // Inside the vm, `window` is the context's global, not `page` itself, and
  // the scripts only accept messages whose source is their own window.
  const send = (data: unknown) => {
    const source = runInNewContext('window', page);
    listeners.forEach((fn) => fn({ source, data }));
  };
  return { page, posted, fetches, intervals, send, listeners };
}

const GEMINI_TAG = '__tokenomics_gemini_msg__';
const LEO_TAG = '__tokenomics_leonardo_msg__';

test('gemini-main run twice in one page: the newer copy reads, the older retires', async () => {
  const code = await bundle('src/content/gemini-main.ts');
  let fetched = 0;
  const p = fakePage({ WIZ_global_data: { SNlM0e: 'at', FdrFJe: 'sid', cfb2h: 'bl' }, fetch: async () => (fetched += 1, new Response('')) });
  let cleared = 0;
  p.page.clearInterval = () => void (cleared += 1);
  // Start times a millisecond apart could tie; pin them so the second is newer.
  runInNewContext('Date.now = () => 1000', p.page);
  runInNewContext(code, p.page);
  runInNewContext('Date.now = () => 2000', p.page);
  runInNewContext(code, p.page);
  p.send({ tag: GEMINI_TAG, kind: 'GO' });
  await ticks();
  assert.equal(fetched, 1, 'one request, from the newer copy');
  assert.equal(cleared, 1, 'the older copy stopped its timer');
  p.send({ tag: GEMINI_TAG, kind: 'READ_NOW', id: 'r' });
  await ticks();
  assert.deepEqual(p.posted.filter((m) => m.kind === 'READ_DONE').map((m) => m.id), ['r'], 'answered once');
});

test('leonardo-main run twice in one page wraps fetch only once', async () => {
  const code = await bundle('src/content/leonardo-main.ts');
  const p = fakePage();
  runInNewContext(code, p.page);
  const wrapped = p.page.fetch;
  runInNewContext(code, p.page);
  assert.equal(p.page.fetch, wrapped);
  assert.equal(p.listeners.length, 1);
});

test('gemini-main makes no request until the relay posts GO', async () => {
  const code = await bundle('src/content/gemini-main.ts');
  const p = fakePage({ WIZ_global_data: { SNlM0e: 'at', FdrFJe: 'sid', cfb2h: 'bl' } });
  runInNewContext(code, p.page);
  p.intervals.forEach((fn) => fn());
  p.send({ tag: GEMINI_TAG, kind: 'READY' });
  p.send({ tag: 'someone-else', kind: 'GO' });
  assert.deepEqual(p.fetches, [], 'no request before consent');
  p.send({ tag: GEMINI_TAG, kind: 'GO' });
  assert.equal(p.fetches.length, 1);
  assert.match(p.fetches[0], /batchexecute/);
  p.send({ tag: GEMINI_TAG, kind: 'STOP' });
  p.intervals.forEach((fn) => fn());
  assert.equal(p.fetches.length, 1, 'nothing after Stop reading');
});

test('leonardo-main posts no token until the relay posts GO', async () => {
  const code = await bundle('src/content/leonardo-main.ts');
  const p = fakePage();
  runInNewContext(code, p.page);
  const pageFetch = p.page.fetch as (u: string, i: RequestInit) => Promise<Response>;
  await pageFetch('https://api.leonardo.ai/v1/graphql', {
    headers: { Authorization: 'Bearer tok' },
    body: JSON.stringify({ variables: { sub: 'user-1' } }),
  });
  assert.equal(p.fetches.length, 1, "the page's own request still goes through");
  assert.equal(p.posted.filter((m) => m.kind === 'LEONARDO_TOKEN').length, 0, 'nothing posted before consent');
  p.send({ tag: LEO_TAG, kind: 'GO' });
  const tokens = p.posted.filter((m) => m.kind === 'LEONARDO_TOKEN');
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].idToken, 'tok');
});

test('leonardo-main takes the user id from the token when no request body carries it', async () => {
  const code = await bundle('src/content/leonardo-main.ts');
  const p = fakePage({ atob }, 'app.leonardo.ai');
  runInNewContext(code, p.page);
  const sub = '0f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b';
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = `${b64({ alg: 'RS256' })}.${b64({ sub, token_use: 'access' })}.sig`;
  const pageFetch = p.page.fetch as (u: string, i: RequestInit) => Promise<Response>;
  // What the page sends today: auth header, but only a feed query with `userId`.
  await pageFetch('https://api.leonardo.ai/v1/graphql', {
    headers: { Authorization: `Bearer ${jwt}` },
    body: JSON.stringify({ operationName: 'GetFeeds', variables: { where: { userId: { _eq: 'other-id' } } } }),
  });
  p.send({ tag: LEO_TAG, kind: 'GO' });
  const tokens = p.posted.filter((m) => m.kind === 'LEONARDO_TOKEN');
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].userSub, sub);
});

// ── gemini-main: "read now" from the popup's Refresh ─────────────────────────

const ticks = () => new Promise((resolve) => setTimeout(resolve, 10));

test('gemini-main READ_NOW before GO: no request, but READ_DONE so the relay is not left waiting', async () => {
  const code = await bundle('src/content/gemini-main.ts');
  const p = fakePage({ WIZ_global_data: { SNlM0e: 'at', FdrFJe: 'sid', cfb2h: 'bl' } });
  runInNewContext(code, p.page);
  p.send({ tag: GEMINI_TAG, kind: 'READ_NOW', id: 'r1' });
  await ticks();
  assert.deepEqual(p.fetches, [], 'the consent gate still holds');
  assert.deepEqual(
    p.posted.filter((m) => m.kind === 'READ_DONE').map((m) => m.id),
    ['r1'],
  );
});

test('gemini-main READ_NOW after GO reads once, posts the usage, then READ_DONE (7-element windows)', async () => {
  // Live shape since late Nov 2026: index6 = cap. 5h: 570 of 600 left → 5%;
  // weekly: 11490 of 12096 left → 5%. index1 stays 0 in these payloads.
  const inner = [1, [
    [11490, 0, 2, [[1796255094, 930488000]], null, null, 12096],
    [570, 0, 1, [[1795668294, 930485000]], null, null, 600],
  ], false];
  const envelope = `)]}'\n\n200\n${JSON.stringify([['wrb.fr', 'jSf9Qc', JSON.stringify(inner), null, null, null, 'generic']])}\n`;
  const fetches: string[] = [];
  const code = await bundle('src/content/gemini-main.ts');
  const p = fakePage({
    WIZ_global_data: { SNlM0e: 'at', FdrFJe: 'sid', cfb2h: 'bl' },
    fetch: async (input: unknown) => {
      fetches.push(String(input));
      return new Response(envelope);
    },
  });
  runInNewContext(code, p.page);
  p.send({ tag: GEMINI_TAG, kind: 'GO' });
  await ticks();
  const before = fetches.length;
  p.send({ tag: GEMINI_TAG, kind: 'READ_NOW', id: 'r2' });
  await ticks();
  assert.equal(fetches.length, before + 1, 'one extra read for the Refresh');
  const kinds = p.posted.map((m) => m.kind);
  assert.ok(kinds.lastIndexOf('GEMINI_USAGE') < kinds.indexOf('READ_DONE'), 'usage is posted before DONE');
  const usage = p.posted.filter((m) => m.kind === 'GEMINI_USAGE').at(-1) as { snapshot: { capturedAt: number } };
  // The MAIN-world copy of the parser must agree with gemini.ts (the tested one).
  const fromPage = JSON.parse(JSON.stringify(usage.snapshot));
  assert.deepEqual(fromPage, JSON.parse(JSON.stringify(mapToSnapshot(inner, usage.snapshot.capturedAt))));
  assert.equal(fromPage.shortWindow.utilization, 5);
  assert.equal(fromPage.longWindow.utilization, 5);
});

/** Runs gemini-main in a fake page, opens the gate, sends READ_NOW and returns READ_DONE's `read`. */
async function geminiReadNow(
  extra: Record<string, unknown>,
  { go = true }: { go?: boolean } = {},
): Promise<{ read: unknown; posted: Record<string, unknown>[] }> {
  const code = await bundle('src/content/gemini-main.ts');
  const p = fakePage(extra);
  runInNewContext(code, p.page);
  if (go) p.send({ tag: GEMINI_TAG, kind: 'GO' });
  await ticks();
  p.send({ tag: GEMINI_TAG, kind: 'READ_NOW', id: 'r' });
  await ticks();
  const done = p.posted.find((m) => m.kind === 'READ_DONE' && m.id === 'r');
  return { read: done?.read, posted: p.posted };
}

const TOKENS = { WIZ_global_data: { SNlM0e: 'at', FdrFJe: 'sid', cfb2h: 'bl' } };

test('gemini-main READ_DONE says why a read did or did not happen (status words only)', async () => {
  assert.equal((await geminiReadNow(TOKENS, { go: false })).read, 'gated');
  assert.equal((await geminiReadNow({})).read, 'no-tokens');
  assert.equal(
    (await geminiReadNow({ ...TOKENS, fetch: async () => new Response('', { status: 400 }) })).read,
    'http-400',
  );
  assert.equal(
    (await geminiReadNow({ ...TOKENS, fetch: async () => Promise.reject(new TypeError('Load failed')) })).read,
    'network-error',
  );
  // 200 with no jSf9Qc entry (the default fake response, or another rpc's).
  assert.equal((await geminiReadNow(TOKENS)).read, 'no-rpc-entry');
  const other = `)]}'\n\n${JSON.stringify([['wrb.fr', 'other', '[]', null]])}\n`;
  assert.equal((await geminiReadNow({ ...TOKENS, fetch: async () => new Response(other) })).read, 'no-rpc-entry');
  const broken = `)]}'\n\n${JSON.stringify([['wrb.fr', 'jSf9Qc', 'not json', null]])}\n`;
  const r = await geminiReadNow({ ...TOKENS, fetch: async () => new Response(broken) });
  assert.equal(r.read, 'parse-empty');
  assert.equal(r.posted.filter((m) => m.kind === 'GEMINI_USAGE').length, 0, 'nothing posted without a payload');
  const good = `)]}'\n\n${JSON.stringify([['wrb.fr', 'jSf9Qc', JSON.stringify([1, [], false]), null]])}\n`;
  assert.equal((await geminiReadNow({ ...TOKENS, fetch: async () => new Response(good) })).read, 'ok');
});

// ── gemini-main: only on its own site; newest copy wins ──────────────────────

test('gemini-main does nothing on another site (a tab that navigated before a re-attach)', async () => {
  const code = await bundle('src/content/gemini-main.ts');
  const p = fakePage({}, 'example.com');
  runInNewContext(code, p.page);
  assert.equal(p.listeners.length, 0);
  assert.equal(p.intervals.length, 0);
});

test('gemini-main takes over from a copy that predates page claims, and stops a numbered one', async () => {
  const code = await bundle('src/content/gemini-main.ts');
  const p = fakePage(TOKENS);
  p.page.__tokenomics_gemini_active__ = true; // a released copy is running
  runInNewContext(code, p.page);
  assert.equal(p.listeners.length, 1, 'the new copy starts');
  assert.ok(p.posted.some((m) => m.kind === 'MAIN_TAKEOVER' && m.version === 3), 'a numbered (test-build) copy stops on this');
  assert.equal(p.page.__tokenomics_gemini_active__, 3);
});

test('gemini-main: an injected copy takes over from an old copy that still looks alive; the old one stops reading', async () => {
  const code = await bundle('src/content/gemini-main.ts');
  let fetched = 0;
  const p = fakePage({ ...TOKENS, fetch: async () => (fetched += 1, new Response('')) });
  runInNewContext('Date.now = () => 1000', p.page);
  runInNewContext(code, p.page); // the copy from page load
  p.send({ tag: GEMINI_TAG, kind: 'GO' });
  await ticks();
  const afterLoad = fetched;
  runInNewContext('Date.now = () => 2000', p.page);
  runInNewContext(code, p.page); // injected after the tab stopped answering
  p.send({ tag: GEMINI_TAG, kind: 'GO' });
  await ticks();
  p.intervals.forEach((fn) => fn()); // both timers fire
  await ticks();
  assert.equal(fetched, afterLoad + 2, 'only the new copy reads: once on GO, once on its timer');
});

test('gemini-main: two READ_NOWs at once (two live relays) share one request', async () => {
  const code = await bundle('src/content/gemini-main.ts');
  let fetched = 0;
  const p = fakePage({ ...TOKENS, fetch: async () => (fetched += 1, new Response('')) });
  runInNewContext(code, p.page);
  p.send({ tag: GEMINI_TAG, kind: 'GO' });
  await ticks();
  const before = fetched;
  p.send({ tag: GEMINI_TAG, kind: 'READ_NOW', id: 'a' });
  p.send({ tag: GEMINI_TAG, kind: 'READ_NOW', id: 'b' });
  await ticks();
  assert.equal(fetched, before + 1);
  assert.deepEqual(p.posted.filter((m) => m.kind === 'READ_DONE').map((m) => m.id).sort(), ['a', 'b']);
});
