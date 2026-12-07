import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { describeError, formatLine, formatReport, prefixed, runCheck, SkipCheck, type CheckResult } from './report';
import { describeSignIn, SIGN_IN_PROBES } from './sign-in-probes';
import { PROVIDER_ORIGINS } from '../site-access';

/** A clock that advances 7 ms per reading, so durations are predictable. */
function fakeClock(): () => number {
  let t = 0;
  return () => (t += 7);
}

test('self-test: a passing check is "ok" with its detail and duration', async () => {
  const result = await runCheck('crypto.digest', async () => '32 bytes', 1_000, fakeClock());
  assert.deepEqual(result, { name: 'crypto.digest', status: 'ok', detail: '32 bytes', ms: 7 });
  assert.equal(formatLine(result), 'crypto.digest: ok — 32 bytes (7 ms)');
});

test('self-test: a hung check is "timeout" and does not hold up the next one', async () => {
  const hung = await runCheck('crypto.generateKey.nonExtractable', () => new Promise(() => undefined), 20);
  assert.equal(hung.status, 'timeout');
  assert.equal(hung.detail, 'no answer after 20 ms');
  const next = await runCheck('crypto.digest', async () => 'fine', 20);
  assert.equal(next.status, 'ok');
});

test('self-test: a failing check is "fail" with the error name and first line only', async () => {
  const result = await runCheck('fetch.claude', async () => {
    throw new TypeError('Load failed\nsecond line with more');
  });
  assert.equal(result.status, 'fail');
  assert.equal(result.detail, 'TypeError: Load failed');
  assert.equal(describeError(new DOMException('Cannot store', 'DataCloneError')), 'DataCloneError: Cannot store');
  assert.equal(describeError({ weird: true }), 'unknown error');
  assert.equal(describeError('x'.repeat(500)).length, 160);
});

test('self-test: a skipped check says why', async () => {
  const result = await runCheck('fetch', async () => {
    throw new SkipCheck('skipped: no consent');
  });
  assert.equal(result.status, 'skip');
  assert.equal(result.detail, 'skipped: no consent');
});

test('self-test: report lines are prefixed per context and one per line', () => {
  const results: CheckResult[] = [
    { name: 'idb.open', status: 'ok', detail: 'opened', ms: 1 },
    { name: 'idb.cryptoKey.put', status: 'timeout', detail: 'no answer\nafter 5000 ms', ms: 5001 },
  ];
  assert.equal(
    formatReport(prefixed('worker', results)),
    'worker.idb.open: ok — opened (1 ms)\nworker.idb.cryptoKey.put: timeout — no answer after 5000 ms (5001 ms)',
  );
  assert.equal(formatLine({ name: 'x', status: 'ok', detail: '', ms: 0 }), 'x: ok (0 ms)');
});

test('self-test: sign-in detail is status, readability and yes/no only', () => {
  assert.equal(describeSignIn(200, true), 'HTTP 200, readable, signed in: yes');
  assert.equal(describeSignIn(401, false), 'HTTP 401, readable, signed in: no');
  assert.equal(describeSignIn(401, null), 'HTTP 401, readable, signed in: n/a (not a cookie session)');
});

test('self-test: sign-in rules read only the shape, and say no to a signed-out answer', () => {
  const rule = (provider: string) => SIGN_IN_PROBES.find((p) => p.provider === provider)?.signedIn;
  assert.equal(rule('chatgpt')?.(200, { accessToken: 't' }), true);
  assert.equal(rule('chatgpt')?.(200, {}), false);
  assert.equal(rule('leonardo')?.(200, null), false);
  assert.equal(rule('leonardo')?.(200, { session: { accessToken: 't' } }), true);
  assert.equal(rule('claude')?.(200, []), false);
  assert.equal(rule('claude')?.(403, [{}]), false);
  assert.equal(rule('perplexity')?.(200, {}), false);
  assert.equal(rule('grok')?.(401, null), false);
  assert.equal(rule('elevenlabs'), null);
});

test('self-test: every sign-in call goes to a host the extension already has', () => {
  const hosts = new Set(Object.values(PROVIDER_ORIGINS).flat().map((o) => new URL(o.replace('/*', '/')).host));
  for (const probe of SIGN_IN_PROBES) assert.ok(hosts.has(new URL(probe.url).host), probe.url);
});
