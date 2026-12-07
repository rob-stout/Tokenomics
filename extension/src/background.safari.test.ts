// The Safari build's background, driven end to end: polls read cookie sites
// only through an open tab of the site (tab-fetch.ts). Built with
// __SAFARI_BUILD__ true (build-tests.mjs). Mocks first: background.ts
// registers listeners on import.
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { resetSafari, safari, siteResponse, type FakeTab } from './__mocks__/safari-tabs';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import type { ExtensionMessage, ExtensionResponse } from './messages';

const onMessage: ((msg: unknown, sender: unknown) => Promise<ExtensionResponse | undefined>)[] = [];
const ignore = { addListener: () => undefined };
const g = globalThis as any;
Object.assign(g.browser.runtime, {
  onMessage: { addListener: (fn: (typeof onMessage)[number]) => onMessage.push(fn) },
  onInstalled: ignore,
  onStartup: ignore,
  getURL: (path: string) => `safari-web-extension://test/${path}`,
});
g.browser.alarms = { onAlarm: ignore, create: async () => undefined, clear: async () => true };
g.browser.action = { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined };
g.browser.storage.onChanged = ignore;
// The Safari value of the build-time define: its MAIN-world scripts (none needed here).
g.__SAFARI_MAIN_WORLD_SCRIPTS__ = [];
g.__DIAGNOSTICS__ = false;
g.chrome.runtime.sendNativeMessage ??= () => undefined;
// The bridge's debounced send runs after a reading; there is no Mac here.
g.chrome.storage ??= { local: { get: (_k: unknown, cb: (i: object) => void) => cb({}), set: (_i: unknown, cb?: () => void) => cb?.() } };

const bg = await import('./background');

const CLAUDE = 'https://claude.ai';
const ORG = '0f3c8a1e-1234-4abc-9def-0123456789ab';
const USAGE = {
  five_hour: { utilization: 16, resets_at: '2030-01-01T03:00:00+00:00' },
  seven_day: { utilization: 26, resets_at: '2030-01-05T06:00:00+00:00' },
};

/** claude.ai, signed in: one chat org and its usage. */
function claudeSite(url: string): Response {
  if (url === `${CLAUDE}/api/organizations`) {
    return siteResponse([{ uuid: ORG, capabilities: ['chat', 'claude_max'], rate_limit_tier: 'default_claude_max_5x' }]);
  }
  if (url === `${CLAUDE}/api/organizations/${ORG}/usage`) return siteResponse(USAGE);
  return siteResponse({}, 404);
}

function tab(id: number, url: string, extra: Partial<FakeTab> = {}): FakeTab {
  return { id, url, status: 'complete', lastAccessed: id, ...extra };
}

async function send(msg: ExtensionMessage, sender: unknown = {}): Promise<ExtensionResponse | undefined> {
  return onMessage[0]!(msg, sender);
}

/** Lets detached reads started by a message run to the end. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// ── Private windows ────────────────────────────────────────

test('safari: a private-window tab is never read through; the reader waits for a normal tab', async () => {
  resetMockBrowser();
  resetSafari([tab(1, `${CLAUDE}/chat`, { incognito: true, active: true })], claudeSite);
  assert.equal(await bg.pollClaude('alarm'), 'no-tab');
  assert.equal(safari.executes, 0);
  assert.equal(mockLocal.data['claudeSnapshot'], undefined);
});

test('safari: with a private and a normal tab open, only the normal one is used', async () => {
  resetMockBrowser();
  resetSafari([tab(1, `${CLAUDE}/a`, { incognito: true, active: true, lastAccessed: 99 }), tab(2, `${CLAUDE}/b`)], claudeSite);
  const used: number[] = [];
  const execute = g.browser.scripting.executeScript;
  g.browser.scripting.executeScript = (details: { target: { tabId: number } }) => {
    used.push(details.target.tabId);
    return execute(details);
  };
  try {
    assert.equal(await bg.pollClaude('alarm'), 'fresh');
  } finally {
    g.browser.scripting.executeScript = execute;
  }
  assert.ok(used.length > 0 && used.every((id) => id === 2));
});

test('safari: a private tab opening the site starts no read; a normal one does', async () => {
  resetMockBrowser();
  resetSafari([tab(2, `${CLAUDE}/b`)], claudeSite);
  await send({ kind: 'SITE_OPENED', provider: 'claude' }, { tab: { id: 1, incognito: true } });
  await settle();
  assert.equal(safari.queries, 0);
  await send({ kind: 'SITE_OPENED', provider: 'claude' }, { tab: { id: 2, incognito: false } });
  await settle();
  assert.ok(safari.queries > 0);
  assert.ok(mockLocal.data['claudeSnapshot']);
});

// ── Tab states under concurrent polls ──────────────────────

test('safari: polls running together each record their own "open the site" state', async () => {
  resetMockBrowser();
  resetSafari([]);
  const outcomes = await Promise.all([bg.pollClaude('alarm'), bg.pollGrok('alarm'), bg.pollUdio('alarm'), bg.pollPerplexity('alarm')]);
  assert.deepEqual(outcomes, ['no-tab', 'no-tab', 'no-tab', 'no-tab']);
  for (const p of ['claude', 'grok', 'udio', 'perplexity']) assert.equal(mockLocal.data[`siteTabState.${p}`], 'no-tab');
  // A tab opens: Claude reads and its note goes; the others keep theirs.
  resetSafari([tab(1, `${CLAUDE}/new`)], claudeSite);
  assert.equal(await bg.pollClaude('manual'), 'fresh');
  assert.equal(mockLocal.data['siteTabState.claude'], undefined);
  assert.equal(mockLocal.data['siteTabState.grok'], 'no-tab');
});
