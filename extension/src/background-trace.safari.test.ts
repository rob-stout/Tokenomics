// The Safari build's read traces: Claude read through an open tab of the
// site (tab-fetch.ts). Built with __SAFARI_BUILD__ true (build-tests.mjs).
// Mocks first: background.ts registers listeners on import.
import { resetMockBrowser } from './__mocks__/browser';
import { resetSafari, siteResponse, type FakeTab } from './__mocks__/safari-tabs';
import { after, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { firstFailureIndex, setTraceSink, type ReadTrace } from './read-trace-core';

const ignore = { addListener: () => undefined };
const g = globalThis as any;
Object.assign(g.browser.runtime, {
  onMessage: ignore,
  onInstalled: ignore,
  onStartup: ignore,
  getURL: (path: string) => `safari-web-extension://test/${path}`,
});
g.browser.alarms = { onAlarm: ignore, create: async () => undefined, clear: async () => true };
g.browser.action = { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined };
g.browser.storage.onChanged = ignore;
g.__SAFARI_MAIN_WORLD_SCRIPTS__ = [];
g.__DIAGNOSTICS__ = false;
g.chrome.runtime.sendNativeMessage ??= () => undefined;
g.chrome.storage ??= { local: { get: (_k: unknown, cb: (i: object) => void) => cb({}), set: (_i: unknown, cb?: () => void) => cb?.() } };

const bg = await import('./background');

const realContains = g.browser.permissions.contains;
after(() => {
  g.browser.permissions.contains = realContains;
  setTraceSink(null);
});

const CLAUDE = 'https://claude.ai';
const ORG = '0f3c8a1e-1234-4abc-9def-0123456789ab';
const USAGE = {
  five_hour: { utilization: 16, resets_at: '2030-01-01T03:00:00+00:00' },
  seven_day: { utilization: 26, resets_at: '2030-01-05T06:00:00+00:00' },
};

function claudeSite(usageStatus = 200) {
  return (url: string): Response => {
    if (url === `${CLAUDE}/api/organizations`) return siteResponse([{ uuid: ORG, capabilities: ['chat', 'claude_pro'] }]);
    if (url === `${CLAUDE}/api/organizations/${ORG}/usage`) return siteResponse(usageStatus === 200 ? USAGE : {}, usageStatus);
    return siteResponse({}, 404);
  };
}

function tab(id: number, extra: Partial<FakeTab> = {}): FakeTab {
  return { id, url: `${CLAUDE}/chat`, status: 'complete', lastAccessed: id, ...extra };
}

async function traceOf(read: () => Promise<unknown>): Promise<{ trace: ReadTrace; outcome: unknown }> {
  const seen: ReadTrace[] = [];
  setTraceSink((t) => seen.push(t));
  let outcome: unknown;
  try {
    outcome = await read();
  } catch (err) {
    outcome = err;
  }
  const own = seen.filter((t) => t.provider !== 'mac-sync');
  assert.equal(own.length, 1);
  return { trace: own[0] as ReadTrace, outcome };
}

const steps = (t: ReadTrace) => t.steps.map((s) => `${s.step} ${s.result}`);
const firstFailure = (t: ReadTrace) => t.steps[firstFailureIndex(t) ?? -1]?.step;

test('safari claude: a good read through the open tab', async () => {
  resetMockBrowser();
  resetSafari([tab(1), tab(2)], claudeSite());
  const { trace, outcome } = await traceOf(() => bg.pollClaude('alarm'));
  assert.equal(outcome, 'fresh');
  assert.equal(trace.ok, true);
  assert.deepEqual(steps(trace), [
    'consent ok',
    'backoff ok',
    'tab ok',
    'organizations ok',
    'usage ok',
    'sign-in ok',
    'parse ok',
    'store ok',
    'sync ok',
  ]);
  assert.equal(trace.steps[2]?.detail, 2, 'how many tabs of the site were open');
});

test('safari claude: no tab open is a gate: not attempted, no first failure; the site is granted', async () => {
  resetMockBrowser();
  resetSafari([], claudeSite());
  const { trace, outcome } = await traceOf(() => bg.pollClaude('alarm'));
  assert.equal(outcome, 'no-tab');
  assert.deepEqual(steps(trace), ['consent ok', 'backoff ok', 'tab no-tab', 'access ok']);
  assert.equal(trace.outcome, 'not-attempted');
  assert.equal(firstFailure(trace), undefined);
});

test('safari claude: a tab Safari won’t script until it reloads, with the site not granted', async () => {
  resetMockBrowser();
  resetSafari([tab(1, { refuses: true })], claudeSite());
  g.browser.permissions.contains = async () => false;
  try {
    const { trace, outcome } = await traceOf(() => bg.pollClaude('alarm'));
    assert.equal(outcome, 'needs-reload');
    assert.deepEqual(steps(trace), ['consent ok', 'backoff ok', 'tab tab-not-ready', 'access no-access']);
    assert.equal(trace.steps[3]?.detail, 1, 'how many of the site’s hosts are missing, never which');
    assert.equal(trace.outcome, 'not-attempted');
  } finally {
    g.browser.permissions.contains = realContains;
  }
});

test('safari claude: the site refuses usage in the tab; the first failure is that request', async () => {
  resetMockBrowser();
  resetSafari([tab(1)], claudeSite(403));
  const { trace, outcome } = await traceOf(() => bg.pollClaude('alarm'));
  assert.equal(outcome, 'signed-out');
  assert.equal(firstFailure(trace), 'usage');
  assert.deepEqual(steps(trace).slice(2, 6), ['tab ok', 'organizations ok', 'usage http-403', 'sign-in signed-out']);
});
