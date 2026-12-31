import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { endpointLabel, OPTIONAL_ENDPOINTS, requestFailure, traceReadError, traceReadOk, traceStored, tracedFetch } from './read-trace-fetch';
import { firstFailureIndex, startTrace } from './read-trace-core';
import { ShapeError } from './shape-error';
import { TimeoutError } from './timeout';

/** tab-fetch.ts's error, by name (importing it would pull in the browser polyfill). */
class TabFetchError extends Error {
  override name = 'TabFetchError';
}

const ORG = '0f3c8a1e-1234-4abc-9def-0123456789ab';

test('endpoint labels: fixed words for the readers’ endpoints, `request` for anything else', () => {
  assert.equal(endpointLabel('https://claude.ai/api/organizations'), 'organizations');
  assert.equal(endpointLabel(`https://claude.ai/api/organizations/${ORG}/usage`), 'usage');
  assert.equal(endpointLabel('https://chatgpt.com/backend-api/wham/usage'), 'codex-usage');
  assert.equal(endpointLabel('https://www.perplexity.ai/rest/billing/quota'), 'quota');
  assert.equal(endpointLabel('https://api.us.elevenlabs.io/v1/user/subscription'), 'subscription');
  assert.equal(endpointLabel('https://cloud.leonardo.ai/api/rest/v1/me'), 'balance');
  // Not on the list, or not exactly: never echoed back.
  assert.equal(endpointLabel('https://claude.ai/api/organizations/acme-corp/usage'), 'request');
  assert.equal(endpointLabel('https://evil.example/api/organizations'), 'request');
  assert.equal(endpointLabel('http://claude.ai/api/organizations'), 'request');
  assert.equal(endpointLabel('not a url'), 'request');
});

test('request failures: classified by error type, never by the site’s text', () => {
  assert.equal(requestFailure(new TypeError('Failed to fetch')), 'network-error');
  assert.equal(requestFailure(new TimeoutError('read', 20)), 'timeout');
  assert.equal(requestFailure(new DOMException('aborted', 'AbortError')), 'timeout');
  assert.equal(requestFailure(new TabFetchError('TimeoutError: the site did not answer within 15000 ms')), 'timeout');
  assert.equal(requestFailure(new TabFetchError('TypeError: Load failed')), 'network-error');
  assert.equal(requestFailure(new TabFetchError('the tab is on another site now')), 'inject-failed');
  assert.equal(requestFailure(new Error('person@example.com')), 'error');
  assert.equal(requestFailure('string thrown'), 'error');
});

test('traced fetch: one step per request with label, status and time; same response and error', async () => {
  const t = startTrace('claude', 'alarm');
  let now = 0;
  const clock = () => (now += 40);
  const site = async (url: string) => {
    if (url.endsWith('/organizations')) return new Response('[]', { status: 200 });
    if (url.includes('usage')) return new Response('', { status: 403 });
    throw new TypeError('Failed to fetch');
  };
  const f = tracedFetch(t, site, { now: clock });
  assert.equal((await f('https://claude.ai/api/organizations')).status, 200);
  assert.equal((await f(`https://claude.ai/api/organizations/${ORG}/usage`)).status, 403);
  await assert.rejects(f('https://claude.ai/api/other'), TypeError);
  assert.deepEqual(t.end()?.steps, [
    { step: 'organizations', result: 'ok', ms: 40 },
    { step: 'usage', result: 'http-403', ms: 40 },
    { step: 'request', result: 'network-error', ms: 40 },
  ]);
});

class FakeAuth extends Error {}
class FakeRateLimit extends Error {}
const kinds = { isAuth: (e: unknown) => e instanceof FakeAuth, isRateLimit: (e: unknown) => e instanceof FakeRateLimit };

function stepsAfter(setup: (t: ReturnType<typeof startTrace>) => void, err: unknown, usingApiKey = false) {
  const t = startTrace('claude', 'alarm');
  setup(t);
  traceReadError(t, err, { ...kinds, usingApiKey });
  return t.end()?.steps.map((s) => `${s.step} ${s.result}`) ?? [];
}

test('read errors: each ends at the step that failed, the rest skipped', () => {
  assert.deepEqual(stepsAfter((t) => t.step('usage', 'http-403'), new FakeAuth()), [
    'usage http-403',
    'sign-in signed-out',
    'parse skipped',
    'store skipped',
    'sync skipped',
  ]);
  assert.deepEqual(stepsAfter((t) => t.step('balance', 'http-401'), new FakeAuth(), true)?.[1], 'sign-in key-rejected');
  assert.deepEqual(stepsAfter((t) => t.step('usage', 'ok'), new ShapeError('claude', 'no five_hour')), [
    'usage ok',
    'sign-in ok',
    'parse bad-shape',
    'store skipped',
    'sync skipped',
  ]);
  assert.deepEqual(stepsAfter((t) => t.step('usage', 'ok'), new SyntaxError('Unexpected token')).slice(2, 3), ['parse bad-shape']);
  assert.deepEqual(stepsAfter((t) => t.step('usage', 'http-429'), new FakeRateLimit()), [
    'usage http-429',
    'sign-in skipped',
    'parse skipped',
    'store skipped',
    'sync skipped',
  ]);
  assert.deepEqual(stepsAfter((t) => traceReadOk(t.step('usage', 'ok')), new Error('quota exceeded')), [
    'usage ok',
    'sign-in ok',
    'parse ok',
    'store store-failed',
    'sync skipped',
  ]);
  assert.deepEqual(stepsAfter((t) => t.step('usage', 'ok'), new Error('mapper threw')).slice(1), [
    'parse error',
    'store skipped',
    'sync skipped',
  ]);
});

test('stored: store and sync recorded, and the read counts as a success', () => {
  const t = startTrace('perplexity', 'alarm');
  t.step('quota', 'http-403');
  traceReadOk(t);
  traceStored(t);
  const ended = t.end();
  assert.equal(ended?.ok, true);
  assert.deepEqual(ended?.steps.slice(-2), [{ step: 'store', result: 'ok' }, { step: 'sync', result: 'ok', detail: 'scheduled' }]);
});

test('read errors: an earlier tolerated failure is not why a later throw happened, nor the first failure', () => {
  const t = startTrace('perplexity', 'alarm');
  const fetchStub = async (url: string) => new Response('{}', { status: url.endsWith('/quota') ? 403 : 200 });
  const f = tracedFetch(t, fetchStub, { optional: OPTIONAL_ENDPOINTS.perplexity });
  return (async () => {
    await f('https://www.perplexity.ai/rest/rate-limit/all');
    await f('https://www.perplexity.ai/rest/billing/quota');
    traceReadError(t, new Error('mapper threw'), kinds);
    const ended = t.end();
    assert.deepEqual(ended?.steps.map((s) => `${s.step} ${s.result}${s.tolerated ? '~' : ''}`), [
      'rate-limits ok',
      'quota http-403~',
      'parse error',
      'store skipped',
      'sync skipped',
    ]);
    assert.equal(ended?.outcome, 'failed');
    assert.equal(ended && ended.steps[firstFailureIndex(ended) ?? -1]?.step, 'parse');
  })();
});

test('read errors: a failing request just before the throw is why; only skips follow', () => {
  const t = startTrace('claude', 'alarm');
  t.step('quota', 'http-403', undefined, undefined, true).step('usage', 'http-500');
  traceReadError(t, new Error('usage fetch failed: 500'), kinds);
  assert.deepEqual(t.steps().slice(2).map((s) => s.result), ['skipped', 'skipped', 'skipped', 'skipped']);
});
