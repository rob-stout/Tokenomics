import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { claimSharedRead, createSunoReader, worthRetrying, type BillingResponse, type SunoReaderDeps } from './suno-reader';
import type { SunoBilling } from '../suno';

const OK: BillingResponse = { ok: true, status: 200, json: async () => ({ total_credits_left: 40, monthly_limit: 50, secret: 'x' }) };

function reader(overrides: Partial<SunoReaderDeps> = {}) {
  const fetches: { token: string; signal: AbortSignal }[] = [];
  const sent: SunoBilling[] = [];
  const r = createSunoReader({
    hasConsent: async () => true,
    readToken: () => 'jwt',
    fetchBilling: async (token, signal) => {
      fetches.push({ token, signal });
      return OK;
    },
    sendBilling: async (billing) => void sent.push(billing),
    fetchTimeoutMs: 30,
    relayTimeoutMs: 30,
    ...overrides,
  });
  return { r, fetches, sent };
}

test('suno reader: one read sends only the picked billing numbers', async () => {
  const f = reader();
  assert.deepEqual(await f.r.fetchAndSend(), { consent: true, read: 'ok', relay: 'ok' });
  assert.deepEqual(f.sent, [{ totalCreditsLeft: 40, monthlyLimit: 50 }]);
  assert.ok(f.r.lastRunAt() > 0);
});

test('suno reader: a Refresh landing mid-read joins that read and gets its result', async () => {
  let release: (r: BillingResponse) => void = () => undefined;
  const f = reader({
    fetchTimeoutMs: 1_000,
    fetchBilling: (token, signal) => {
      f.fetches.push({ token, signal });
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  const timer = f.r.fetchAndSend();
  const refresh = f.r.fetchAndSend();
  assert.equal(refresh, timer, 'the same in-flight read');
  await new Promise((resolve) => setTimeout(resolve, 5)); // the request is out
  assert.equal(f.r.fetchAndSend(), timer, 'still the same read while the request is out');
  release(OK);
  assert.deepEqual(await refresh, { consent: true, read: 'ok', relay: 'ok' });
  assert.equal(f.fetches.length, 1);
});

test('suno reader: a hung fetch times out, is aborted, and releases the shared read', async () => {
  let calls = 0;
  const f = reader({
    fetchBilling: (token, signal) => {
      calls += 1;
      f.fetches.push({ token, signal });
      return calls === 1 ? new Promise(() => undefined) : Promise.resolve(OK);
    },
  });
  assert.deepEqual(await f.r.fetchAndSend(), { consent: true, read: 'timeout', relay: 'skipped' });
  assert.equal(f.fetches[0]?.signal.aborted, true);
  assert.deepEqual(await f.r.fetchAndSend(), { consent: true, read: 'ok', relay: 'ok' }, 'the next read starts fresh');
});

test('suno reader: a relay that never answers is bounded too', async () => {
  const f = reader({ sendBilling: () => new Promise(() => undefined) });
  assert.deepEqual(await f.r.fetchAndSend(), { consent: true, read: 'ok', relay: 'timeout' });
});

test('suno reader: statuses for consent, token, HTTP and network failures', async () => {
  assert.deepEqual(await reader({ hasConsent: async () => false }).r.fetchAndSend(), {
    consent: false,
    read: 'no-consent',
    relay: 'skipped',
  });
  assert.deepEqual(
    await reader({ hasConsent: () => Promise.reject(new Error('storage gone')) }).r.fetchAndSend(),
    { consent: false, read: 'no-consent', relay: 'skipped' },
    'a consent check that throws is not consent',
  );
  assert.equal((await reader({ readToken: () => null }).r.fetchAndSend())?.read, 'no-token');
  const http = await reader({ fetchBilling: async () => ({ ok: false, status: 401, json: async () => ({}) }) }).r.fetchAndSend();
  assert.equal(http?.read, 'http-401');
  assert.equal(
    (await reader({ fetchBilling: () => Promise.reject(new TypeError('Load failed')) }).r.fetchAndSend())?.read,
    'network-error',
  );
  assert.equal(
    (await reader({ fetchBilling: async () => ({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError('bad')) }) }).r.fetchAndSend())?.read,
    'script-error',
  );
});

test('suno reader: only a missing or expired token is retried soon', () => {
  assert.equal(worthRetrying('no-token'), true);
  assert.equal(worthRetrying('http-401'), true);
  assert.equal(worthRetrying('http-403'), true);
  for (const read of ['ok', 'no-consent', 'http-500', 'network-error', 'timeout', 'script-error']) {
    assert.equal(worthRetrying(read), false, read);
  }
});

test('suno reader: a copy that may not read (superseded, or another copy owns the reads) does nothing', async () => {
  const f = reader({ mayRead: () => false });
  assert.equal(await f.r.fetchAndSend(), null);
  assert.equal(f.fetches.length, 0, 'no billing request');
  assert.equal(f.sent.length, 0);
});

test('suno claim: one live copy owns the reads; a silent owner is taken over after the hold', () => {
  const hold = 300_000;
  const a = claimSharedRead(null, 'aaa', 1_000, hold);
  assert.equal(a, 'aaa:1000');
  assert.equal(claimSharedRead(a, 'bbb', 2_000, hold), null, 'another copy defers to the owner');
  assert.equal(claimSharedRead(a, 'aaa', 240_000, hold), 'aaa:240000', 'the owner renews');
  assert.equal(claimSharedRead('aaa:1000', 'bbb', 1_000 + hold, hold), `bbb:${1_000 + hold}`, 'a silent owner lapses');
  assert.equal(claimSharedRead('garbage', 'bbb', 5, hold), 'bbb:5');
  assert.equal(claimSharedRead('aaa:9000', 'bbb', 5_000, hold), 'bbb:5000', 'a claim "in the future" does not block');
});
