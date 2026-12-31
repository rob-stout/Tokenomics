import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { runInNewContext } from 'node:vm';
import { geminiFromAnswer, makeOneShot, MAX_RESPONSE_CHARS, ONE_SHOT_FAILURE_LIMIT, sunoFromAnswer, type OneShotDeps } from './one-shot';
import { fetchGeminiUsageInPage } from './content/gemini-usage-fetch';
import { fetchSunoBillingInPage } from './content/suno-billing-fetch';
import { pickBilling, readSessionToken, SUNO_BILLING_FIELDS, SUNO_BILLING_URL } from './suno';
import { mapToSnapshot } from './gemini';

// ── The functions that run in the page: self-contained, fixture responses ──

/**
 * Runs `fn` the way executeScript does: only its source, in a fresh context
 * with nothing but the page's globals. A reference to anything from this
 * module would throw here.
 */
async function inPage<T>(fn: (...args: never[]) => Promise<T>, args: unknown[], page: Record<string, unknown>): Promise<T> {
  const ctx = { AbortController, URLSearchParams, JSON, setTimeout, clearTimeout, ...page };
  (ctx as Record<string, unknown>).window = ctx;
  (ctx as Record<string, unknown>).globalThis = ctx;
  const run = runInNewContext(`(${fn.toString()})`, ctx) as (...a: unknown[]) => Promise<T>;
  return JSON.parse(JSON.stringify(await run(...args))) as T;
}

/** Just before the fixture's reset times, so they are plausible. */
const NOW = 1795660000_000;
const INNER = [1, [[11490, 0, 2, [[1796255094, 0]], null, null, 12096], [570, 0, 1, [[1795668294, 0]], null, null, 600]], false];
const ENVELOPE = `)]}'\n\n200\n${JSON.stringify([['wrb.fr', 'jSf9Qc', JSON.stringify(INNER), null, null, null, 'generic']])}\n`;
const WIZ = { WIZ_global_data: { SNlM0e: 'at-token', FdrFJe: 'sid', cfb2h: 'bl' } };
const gemini = { location: { hostname: 'gemini.google.com' } };

test('gemini one-shot (in page): reads with the page tokens and returns the response text; the tokens stay in the page', async () => {
  const requests: { url: string; body: string }[] = [];
  const got = await inPage(fetchGeminiUsageInPage, [1_000, MAX_RESPONSE_CHARS], {
    ...gemini,
    ...WIZ,
    fetch: async (url: string, init: { body: string }) => {
      requests.push({ url, body: init.body });
      return new Response(ENVELOPE);
    },
  });
  assert.deepEqual(got, { status: 'ok', text: ENVELOPE });
  assert.match(requests[0]?.url ?? '', /^\/_\/BardChatUi\/data\/batchexecute\?rpcids=jSf9Qc/);
  assert.match(requests[0]?.body ?? '', /at=at-token/);
});

test('gemini one-shot (in page): every way it can end is a status word, never a throw', async () => {
  assert.deepEqual(await inPage(fetchGeminiUsageInPage, [1_000, 10], { ...gemini }), { status: 'no-tokens' });
  assert.deepEqual(await inPage(fetchGeminiUsageInPage, [1_000, 10], { location: { hostname: 'evil.example' }, ...WIZ }), { status: 'wrong-site' });
  assert.deepEqual(
    await inPage(fetchGeminiUsageInPage, [1_000, 10], { ...gemini, ...WIZ, fetch: async () => new Response('', { status: 400 }) }),
    { status: 'http-400' },
  );
  assert.deepEqual(
    await inPage(fetchGeminiUsageInPage, [1_000, 10], { ...gemini, ...WIZ, fetch: async () => Promise.reject(new TypeError('Load failed')) }),
    { status: 'network-error' },
  );
  const hang = (_u: unknown, init: { signal: AbortSignal }) =>
    new Promise((_r, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  assert.deepEqual(await inPage(fetchGeminiUsageInPage, [20, 10], { ...gemini, ...WIZ, fetch: hang }), { status: 'timeout' });
  assert.equal((await inPage(fetchGeminiUsageInPage, [1_000, 5], { ...gemini, ...WIZ, fetch: async () => new Response('0123456789') })) .status, 'ok');
});

const suno = { location: { hostname: 'suno.com' }, document: { cookie: 'a=b; __session=aa.bb.cc; c=d' } };
const BILLING = { total_credits_left: 40, monthly_limit: 50, monthly_usage: 10, credits: 40, is_active: true, subscription_type: 'pro', email: 'x@y.z', card: { last4: '4242' } };

test('suno one-shot (in page): uses the session cookie and returns only the listed billing fields', async () => {
  let auth = '';
  let url = '';
  const got = await inPage(fetchSunoBillingInPage, [SUNO_BILLING_URL, [...SUNO_BILLING_FIELDS], 1_000], {
    ...suno,
    fetch: async (u: string, init: { headers: Record<string, string> }) => {
      url = u;
      auth = init.headers.Authorization ?? '';
      return new Response(JSON.stringify(BILLING));
    },
  });
  assert.equal(url, SUNO_BILLING_URL);
  assert.equal(auth, 'Bearer aa.bb.cc');
  assert.deepEqual(got, {
    status: 'ok',
    billing: { total_credits_left: 40, monthly_limit: 50, monthly_usage: 10, credits: 40, is_active: true, subscription_type: 'pro' },
  });
});

test('suno one-shot (in page): statuses for no cookie, HTTP, network and the wrong site', async () => {
  assert.deepEqual(await inPage(fetchSunoBillingInPage, [SUNO_BILLING_URL, [], 1_000], { ...suno, document: { cookie: '' } }), { status: 'no-token' });
  assert.deepEqual(
    await inPage(fetchSunoBillingInPage, [SUNO_BILLING_URL, [], 1_000], { ...suno, fetch: async () => new Response('', { status: 401 }) }),
    { status: 'http-401' },
  );
  assert.deepEqual(
    await inPage(fetchSunoBillingInPage, [SUNO_BILLING_URL, [], 1_000], { ...suno, fetch: async () => Promise.reject(new TypeError('x')) }),
    { status: 'network-error' },
  );
  assert.deepEqual(await inPage(fetchSunoBillingInPage, [SUNO_BILLING_URL, [], 1_000], { ...suno, location: { hostname: 'evil.example' } }), {
    status: 'wrong-site',
  });
});

test('suno one-shot: its cookie parsing agrees with suno.ts readSessionToken', async () => {
  for (const cookie of ['__session=aa.bb.cc', 'x=1; __session=a-b.c_d.e', '__session=not-a-jwt', '__session_x=aa.bb.cc', '', '__session=aa.bb.cc; __session=dd.ee.ff']) {
    const got = await inPage(fetchSunoBillingInPage, [SUNO_BILLING_URL, [], 1_000], {
      location: { hostname: 'suno.com' },
      document: { cookie },
      fetch: async () => new Response('{}'),
    });
    assert.equal(got.status === 'no-token', readSessionToken(cookie) === null, cookie);
  }
});

test('suno one-shot: the fields it brings back are all pickBilling reads', () => {
  const only = Object.fromEntries(SUNO_BILLING_FIELDS.map((f) => [f, (BILLING as Record<string, unknown>)[f]]));
  assert.deepEqual(pickBilling(only), pickBilling(BILLING));
});

// ── Checked again here: what comes back is untrusted ──────────────────────

test('gemini answer: parsed with gemini.ts; hostile shapes become status words', () => {
  const ok = geminiFromAnswer({ status: 'ok', text: ENVELOPE }, NOW);
  assert.ok('snapshot' in ok);
  assert.deepEqual(ok.snapshot, mapToSnapshot(INNER, NOW));
  // Resets far from now are not a usage window's: never stored or sent on.
  assert.deepEqual(geminiFromAnswer({ status: 'ok', text: ENVELOPE }, 1), { read: 'bad-shape' });
  for (const [raw, read] of [
    [null, 'invalid'],
    [{ status: 'pwned; rm -rf' }, 'invalid'],
    [{ status: 'http-503' }, 'http-503'],
    [{ status: 'ok', text: 42 }, 'bad-shape'],
    [{ status: 'ok', text: 'x'.repeat(MAX_RESPONSE_CHARS + 1) }, 'bad-shape'],
    [{ status: 'ok', text: 'hello' }, 'no-rpc-entry'],
    [{ status: 'ok', text: `[["wrb.fr","jSf9Qc","not json"]]` }, 'parse-empty'],
  ] as const) {
    const got = geminiFromAnswer(raw, NOW);
    assert.deepEqual(got, { read }, JSON.stringify(raw)?.slice(0, 60));
  }
  const hugeReset = [1, [[1, 0.5, 1, [[1e20, 0]], null, null, 2]], false];
  const env = JSON.stringify([['wrb.fr', 'jSf9Qc', JSON.stringify(hugeReset)]]);
  assert.deepEqual(geminiFromAnswer({ status: 'ok', text: env }, NOW), { read: 'bad-shape' });
});

test('suno answer: pickBilling again; no credit numbers or hostile values are bad-shape', () => {
  assert.deepEqual(sunoFromAnswer({ status: 'ok', billing: { total_credits_left: 40, monthly_limit: 50 } }), {
    billing: { totalCreditsLeft: 40, monthlyLimit: 50 },
  });
  assert.deepEqual(sunoFromAnswer({ status: 'ok', billing: { total_credits_left: 'lots', monthly_limit: Infinity } }), { read: 'bad-shape' });
  assert.deepEqual(sunoFromAnswer({ status: 'ok' }), { read: 'bad-shape' });
  assert.deepEqual(sunoFromAnswer({ status: 'no-token' }), { read: 'no-token' });
  assert.deepEqual(sunoFromAnswer('ok'), { read: 'invalid' });
});

// ── The background side: gates, store, limit ──────────────────────────────

function deps(over: Partial<OneShotDeps> & { answer?: unknown } = {}) {
  const calls: { world: string; tabId: number; args: unknown[] }[] = [];
  const stored: unknown[] = [];
  let log: Record<string, number[]> = {};
  const d: OneShotDeps = {
    scripting: {
      async executeScript({ target, world, args }) {
        calls.push({ world, tabId: target.tabId, args });
        return [{ result: over.answer ?? { status: 'ok', billing: { total_credits_left: 40, monthly_limit: 50 } } }];
      },
    },
    hasConsent: async () => true,
    hasAccess: async () => true,
    storeGemini: async (s) => void stored.push(s),
    storeSuno: async (b) => void stored.push(b),
    failures: { get: async () => log, set: async (l) => void (log = l) },
    now: () => NOW,
    ...over,
  };
  return { d, calls, stored };
}

const SUNO = 'https://suno.com/*' as const;
const GEMINI = 'https://gemini.google.com/*' as const;

test('one-shot: Suno runs in the isolated world, Gemini in the page world; a reading is stored through the normal path', async () => {
  const s = deps();
  assert.deepEqual(await makeOneShot(s.d)(SUNO, { id: 3, incognito: false }), { read: 'ok', relay: 'ok' });
  assert.equal(s.calls[0]?.world, 'ISOLATED');
  assert.deepEqual(s.stored, [{ totalCreditsLeft: 40, monthlyLimit: 50 }]);
  const g = deps({ answer: { status: 'ok', text: ENVELOPE } });
  assert.deepEqual(await makeOneShot(g.d)(GEMINI, { id: 4, incognito: false }), { read: 'ok', relay: 'ok' });
  assert.equal(g.calls[0]?.world, 'MAIN');
  assert.equal(g.stored.length, 1);
});

test('one-shot: never in a private tab, never before consent, never without site access', async () => {
  const p = deps();
  assert.equal((await makeOneShot(p.d)(SUNO, { id: 3, incognito: true })).read, 'none');
  // Chrome and Edge always say: a tab that doesn't is taken for private.
  assert.equal((await makeOneShot(p.d)(SUNO, { id: 3 })).read, 'none');
  const c = deps({ hasConsent: async () => false });
  assert.equal((await makeOneShot(c.d)(SUNO, { id: 3, incognito: false })).read, 'no-consent');
  const a = deps({ hasAccess: async () => false });
  assert.equal((await makeOneShot(a.d)(SUNO, { id: 3, incognito: false })).read, 'no-access', 'not "reload the tab"');
  assert.equal(p.calls.length + c.calls.length + a.calls.length, 0, 'nothing ran in any of those tabs');
});

test('one-shot: a tab that can\\u2019t run scripts is cannot-run; a store that fails is relay failed', async () => {
  const refused = deps({
    scripting: {
      executeScript: async () => {
        throw new Error('Could not execute script on this tab.');
      },
    },
  });
  const got = await makeOneShot(refused.d)(SUNO, { id: 3, incognito: false });
  assert.equal(got.read, 'cannot-run');
  const failing = deps({ storeSuno: async () => Promise.reject(new Error('quota')) });
  assert.deepEqual(await makeOneShot(failing.d)(SUNO, { id: 3, incognito: false }), { read: 'ok', relay: 'failed', detail: 'Error: quota' });
});

test('one-shot: a tab that keeps failing (signed out) is left alone after a few tries', async () => {
  const s = deps({ answer: { status: 'no-token' } });
  const shot = makeOneShot(s.d);
  for (let i = 0; i < ONE_SHOT_FAILURE_LIMIT; i += 1) assert.equal((await shot(SUNO, { id: 9, incognito: false })).read, 'no-token');
  assert.equal((await shot(SUNO, { id: 9, incognito: false })).read, 'rate-limited');
  assert.equal(s.calls.length, ONE_SHOT_FAILURE_LIMIT);
  assert.equal((await shot(SUNO, { id: 10, incognito: false })).read, 'no-token', 'other tabs are not affected');
});

test('one-shot: the diagnostics probe runs first in a silent tab, and its failure changes nothing', async () => {
  const probed: number[] = [];
  const s = deps({ probe: async (id) => void probed.push(id) });
  await makeOneShot(s.d)(SUNO, { id: 5, incognito: false });
  assert.deepEqual(probed, [5]);
  const broken = deps({ probe: async () => Promise.reject(new Error('x')) });
  assert.equal((await makeOneShot(broken.d)(SUNO, { id: 5, incognito: false })).read, 'ok');
});

test('one-shot: one that never settles still counts toward the limit, so it is not started on every Refresh', async () => {
  const s = deps({ scripting: { executeScript: () => new Promise(() => undefined) } });
  const shot = makeOneShot(s.d);
  for (let i = 0; i < ONE_SHOT_FAILURE_LIMIT; i += 1) void shot(SUNO, { id: 11, incognito: false });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal((await shot(SUNO, { id: 11, incognito: false })).read, 'rate-limited');
});

test('one-shot: a read that works takes its attempt back (a healthy orphaned tab is never limited)', async () => {
  const s = deps();
  const shot = makeOneShot(s.d);
  for (let i = 0; i < ONE_SHOT_FAILURE_LIMIT + 2; i += 1) assert.equal((await shot(SUNO, { id: 12, incognito: false })).read, 'ok');
});
