// Must be imported before anything that imports the polyfill (storage.ts).
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { after, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { fakeKeyStore } from './__mocks__/key-store';
import { setApiKey, setKeyStoreForTests } from './storage';
import { firstFailureIndex, setTraceSink, type ReadTrace } from './read-trace-core';

/**
 * Read traces from the Chrome/Edge background (fetch from the worker with
 * cookies): Claude's cookie reader and ElevenLabs with a pasted API key,
 * driven through the real polls.
 */
const ignore = { addListener: () => undefined };
const g = globalThis as any;
Object.assign(g.browser.runtime, { onMessage: ignore, onInstalled: ignore, onStartup: ignore });
g.browser.alarms = { onAlarm: ignore, create: async () => undefined, clear: async () => true };
g.browser.action = { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined };
g.browser.storage.onChanged = ignore;
g.__SAFARI_MAIN_WORLD_SCRIPTS__ = null;
g.__DIAGNOSTICS__ = false;
g.chrome.runtime.sendNativeMessage ??= () => undefined;
g.chrome.storage ??= { local: { get: (_k: unknown, cb: (i: object) => void) => cb({}), set: (_i: unknown, cb?: () => void) => cb?.() } };

const bg = await import('./background');

const realFetch = g.fetch;
after(() => {
  g.fetch = realFetch;
  setTraceSink(null);
});

const ORG = '0f3c8a1e-1234-4abc-9def-0123456789ab';
const USAGE = {
  five_hour: { utilization: 16, resets_at: '2030-01-01T03:00:00+00:00' },
  seven_day: { utilization: 26, resets_at: '2030-01-05T06:00:00+00:00' },
};

type Site = (url: string) => Response | Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Runs `read` with `site` behind fetch; returns the one trace it left. */
async function traceOf(site: Site, read: () => Promise<unknown>): Promise<{ trace: ReadTrace; outcome: unknown }> {
  const seen: ReadTrace[] = [];
  setTraceSink((t) => seen.push(t));
  g.fetch = async (url: string) => site(url);
  let outcome: unknown;
  try {
    outcome = await read();
  } catch (err) {
    outcome = err;
  }
  const own = seen.filter((t) => t.provider !== 'mac-sync');
  assert.equal(own.length, 1, 'one trace per read');
  return { trace: own[0] as ReadTrace, outcome };
}

const steps = (t: ReadTrace) => t.steps.map((s) => `${s.step} ${s.result}`);
const firstFailure = (t: ReadTrace) => t.steps[firstFailureIndex(t) ?? -1]?.step;

function claudeSite(usage: () => Response): Site {
  return (url) => {
    if (url === 'https://claude.ai/api/organizations') return json([{ uuid: ORG, capabilities: ['chat', 'claude_pro'] }]);
    if (url === `https://claude.ai/api/organizations/${ORG}/usage`) return usage();
    return json({}, 404);
  };
}

// ── Claude (cookie transport, background fetch) ────────────

test('chrome claude: a good read, every step ok', async () => {
  resetMockBrowser();
  const { trace, outcome } = await traceOf(claudeSite(() => json(USAGE)), () => bg.pollClaude('alarm'));
  assert.equal(outcome, 'fresh');
  assert.equal(trace.provider, 'claude');
  assert.equal(trace.trigger, 'alarm');
  assert.equal(trace.ok, true);
  assert.deepEqual(steps(trace), [
    'consent ok',
    'backoff ok',
    'organizations ok',
    'usage ok',
    'sign-in ok',
    'parse ok',
    'store ok',
    'sync ok',
  ]);
  assert.ok(trace.steps.every((s) => s.step !== 'tab'), 'Chrome has no tab step');
  assert.ok(!JSON.stringify(trace).includes(ORG), 'the org id never reaches the trace');
});

test('chrome claude: a 403 on usage is the first failure, then signed out', async () => {
  resetMockBrowser();
  const { trace, outcome } = await traceOf(claudeSite(() => json({ error: 'person@example.com' }, 403)), () => bg.pollClaude('manual'));
  assert.equal(outcome, 'signed-out');
  assert.equal(trace.trigger, 'refresh');
  assert.equal(trace.ok, false);
  assert.equal(firstFailure(trace), 'usage');
  assert.deepEqual(steps(trace).slice(3), ['usage http-403', 'sign-in signed-out', 'parse skipped', 'store skipped', 'sync skipped']);
  assert.ok(!JSON.stringify(trace).includes('example.com'));
});

test('chrome claude: a network failure names the request that failed; the read still rejects', async () => {
  resetMockBrowser();
  const { trace, outcome } = await traceOf(
    () => {
      throw new TypeError('Failed to fetch');
    },
    () => bg.pollClaude('alarm'),
  );
  assert.ok(outcome instanceof TypeError);
  assert.equal(firstFailure(trace), 'organizations');
  assert.equal(trace.steps[2]?.result, 'network-error');
});

test('chrome claude: a rate-limit backoff ends the read at the backoff gate', async () => {
  resetMockBrowser();
  mockLocal.data['claudeBackoff'] = { until: Date.now() + 60_000, nextDelayMs: 600_000 };
  const { trace, outcome } = await traceOf(claudeSite(() => json(USAGE)), () => bg.pollClaude('alarm'));
  assert.equal(outcome, 'backoff');
  assert.deepEqual(steps(trace), ['consent ok', 'backoff backoff']);
  assert.equal(trace.outcome, 'not-attempted', 'a gate, not a failure');
  assert.equal(firstFailure(trace), undefined);
});

// ── ElevenLabs with a pasted API key ───────────────────────

const KEY = 'sk_test_0000000000000000';
const SUBSCRIPTION = { character_count: 10, character_limit: 100, next_character_count_reset_unix: 1_900_000_000, tier: 'starter' };

test('api key elevenlabs: a good read with the key', async () => {
  resetMockBrowser();
  setKeyStoreForTests(fakeKeyStore());
  await setApiKey('elevenlabs', KEY);
  const { trace, outcome } = await traceOf(
    (url) => (url === 'https://api.us.elevenlabs.io/v1/user/subscription' ? json(SUBSCRIPTION) : json({}, 404)),
    () => bg.pollElevenLabs('alarm'),
  );
  assert.equal(outcome, 'fresh');
  assert.equal(trace.ok, true);
  assert.deepEqual(steps(trace), ['consent ok', 'backoff ok', 'key ok', 'subscription ok', 'sign-in ok', 'parse ok', 'store ok', 'sync ok']);
  assert.equal(trace.steps[2]?.detail, 'api-key');
  assert.ok(!JSON.stringify(trace).includes(KEY), 'the key never reaches the trace');
});

test('api key elevenlabs: a refused key is `key-rejected`, after the request’s status', async () => {
  resetMockBrowser();
  setKeyStoreForTests(fakeKeyStore());
  await setApiKey('elevenlabs', KEY);
  const { trace, outcome } = await traceOf(() => json({ detail: 'invalid' }, 401), () => bg.pollElevenLabs('alarm'));
  assert.equal(outcome, 'signed-out');
  assert.equal(firstFailure(trace), 'subscription');
  assert.deepEqual(steps(trace).slice(3, 5), ['subscription http-401', 'sign-in key-rejected']);
});

test('api key elevenlabs: a key that no longer decrypts is `key-store-error`, and nothing is requested', async () => {
  resetMockBrowser();
  setKeyStoreForTests(fakeKeyStore());
  await setApiKey('elevenlabs', KEY);
  // The encryption key is gone (e.g. IndexedDB was cleared): the saved key can't be read.
  setKeyStoreForTests(fakeKeyStore());
  let requests = 0;
  const { trace, outcome } = await traceOf(
    () => {
      requests += 1;
      return json(SUBSCRIPTION);
    },
    () => bg.pollElevenLabs('alarm'),
  );
  assert.equal(outcome, 'no-credentials');
  assert.equal(requests, 0);
  assert.deepEqual(steps(trace), ['consent ok', 'backoff ok', 'key key-store-error', 'credentials no-credentials']);
  assert.equal(firstFailure(trace), 'key');
});

// ── Throws the reader didn't record ────────────────────────

test('chrome claude: a throw before the reader’s own try still ends the trace as failed', async () => {
  resetMockBrowser();
  const get = mockLocal.get;
  mockLocal.get = async (keys) => {
    if ([keys].flat().includes('claudeBackoff')) throw new Error('storage broke');
    return get(keys);
  };
  try {
    const { trace, outcome } = await traceOf(claudeSite(() => json(USAGE)), () => bg.pollClaude('alarm'));
    assert.ok(outcome instanceof Error);
    assert.equal(trace.outcome, 'failed');
    assert.deepEqual(steps(trace), ['consent ok', 'read error']);
    assert.equal(firstFailure(trace), 'read');
  } finally {
    mockLocal.get = get;
  }
});

// ── ChatGPT: the estimate is a normal reading for some plans ───────

const TOKEN_SESSION = { accessToken: 'fake-access-token-0000' };

test('chatgpt: allowance endpoints refused (tolerated) → the estimate is the reading, and the read worked', async () => {
  resetMockBrowser();
  const { trace, outcome } = await traceOf(
    (url) => (url.endsWith('/api/auth/session') ? json(TOKEN_SESSION) : json({}, 403)),
    () => bg.recomputeChatGPTSnapshot('alarm'),
  );
  assert.equal(outcome, 'estimate');
  assert.equal(trace.outcome, 'ok');
  assert.equal(firstFailure(trace), undefined);
  assert.ok(steps(trace).includes('parse skipped'));
  assert.ok(trace.steps.some((s) => s.step === 'codex-usage' && s.tolerated));
});

test('chatgpt: the session endpoint failing is a real failure even though the estimate still runs', async () => {
  resetMockBrowser();
  const { trace, outcome } = await traceOf(() => json({}, 502), () => bg.recomputeChatGPTSnapshot('alarm'));
  assert.equal(outcome, 'estimate');
  assert.equal(trace.outcome, 'failed');
  assert.equal(firstFailure(trace), 'session');
});
