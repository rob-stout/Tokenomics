// The Safari build's background, driven end to end: polls read cookie sites
// only through an open tab of the site (tab-fetch.ts). Built with
// __SAFARI_BUILD__ true (build-tests.mjs). Mocks first: background.ts
// registers listeners on import.
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { resetSafari, safari, siteResponse, type FakeTab } from './__mocks__/safari-tabs';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import type { ExtensionMessage, ExtensionResponse } from './messages';
import { setTabTimeoutsForTests, TabFetchError } from './tab-fetch';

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

// ── Failures and time limits ───────────────────────────────

const STORED_CLAUDE = { provider: 'claude', capturedAt: 1, shortWindow: { label: '5-Hour Window', utilization: 50 } };

/** Signed in, with an older reading, as a tab failure must leave it. */
function seedClaude(): void {
  mockLocal.data['claudeAuth'] = 'authenticated';
  mockLocal.data['claudeSnapshot'] = STORED_CLAUDE;
}

function assertClaudeUntouched(): void {
  assert.equal(mockLocal.data['claudeAuth'], 'authenticated');
  assert.deepEqual(mockLocal.data['claudeSnapshot'], STORED_CLAUDE);
}

/** A site that never answers until the in-tab abort fires. */
function stalledSite(_url: string, init: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  });
}

async function withShortTabLimits(run: () => Promise<void>): Promise<void> {
  setTabTimeoutsForTests({ check: 20, request: 60, fetch: 30 });
  try {
    await run();
  } finally {
    setTabTimeoutsForTests(null);
  }
}

test('safari: the site not answering in the tab is a failed read, never "signed out"', async () => {
  await withShortTabLimits(async () => {
    resetMockBrowser();
    seedClaude();
    resetSafari([tab(1, `${CLAUDE}/new`)], stalledSite);
    await assert.rejects(bg.pollClaude('alarm'), (err: unknown) => err instanceof TabFetchError && /TimeoutError/.test(err.message));
    assertClaudeUntouched();
    assert.equal(mockLocal.data['siteTabState.claude'], undefined);
  });
});

test('safari: a tab whose script never comes back fails the read in time', async () => {
  await withShortTabLimits(async () => {
    resetMockBrowser();
    seedClaude();
    // Answers the "still on the site" check, then hangs on the request.
    const t = tab(1, `${CLAUDE}/new`);
    resetSafari([t], claudeSite);
    const execute = g.browser.scripting.executeScript;
    g.browser.scripting.executeScript = (details: { args: unknown[] }) =>
      typeof details.args[0] === 'string' ? execute(details) : new Promise(() => undefined);
    try {
      await assert.rejects(bg.pollClaude('alarm'), (err: unknown) => (err as Error).name === 'TimeoutError');
    } finally {
      g.browser.scripting.executeScript = execute;
    }
    assertClaudeUntouched();
  });
});

test('safari: a "still on the site" check that hangs is a failed read, not "needs reload"', async () => {
  await withShortTabLimits(async () => {
    resetMockBrowser();
    seedClaude();
    resetSafari([tab(1, `${CLAUDE}/new`, { hangs: true })], claudeSite);
    await assert.rejects(bg.pollClaude('alarm'), TabFetchError);
    assertClaudeUntouched();
    assert.equal(mockLocal.data['siteTabState.claude'], undefined);
  });
});

test('safari: Safari refusing scripts in a loaded tab is "needs reload"; in a loading tab it is a failed read', async () => {
  resetMockBrowser();
  seedClaude();
  resetSafari([tab(1, `${CLAUDE}/new`, { refuses: true })], claudeSite);
  assert.equal(await bg.pollClaude('alarm'), 'needs-reload');
  assert.equal(mockLocal.data['siteTabState.claude'], 'needs-reload');
  assertClaudeUntouched();

  resetMockBrowser();
  seedClaude();
  resetSafari([tab(1, `${CLAUDE}/new`, { refuses: true, status: 'loading' })], claudeSite);
  await assert.rejects(bg.pollClaude('alarm'), TabFetchError);
  assert.equal(mockLocal.data['siteTabState.claude'], undefined);
  assertClaudeUntouched();
});

test('safari: the next tab is tried when the first refuses, and the read goes through it', async () => {
  resetMockBrowser();
  resetSafari([tab(1, `${CLAUDE}/a`, { refuses: true, active: true }), tab(2, `${CLAUDE}/b`)], claudeSite);
  assert.equal(await bg.pollClaude('alarm'), 'fresh');
  assert.equal(mockLocal.data['claudeAuth'], 'authenticated');
});

test('safari: an answer redirected to another site is refused before anything is read from it', async () => {
  resetMockBrowser();
  seedClaude();
  let bodyRead = false;
  resetSafari([tab(1, `${CLAUDE}/new`)], (url) => {
    const res = siteResponse({ secret: true }, 200, 'https://elsewhere.example/landing');
    const realArrayBuffer = res.arrayBuffer.bind(res);
    res.arrayBuffer = () => {
      bodyRead = true;
      return realArrayBuffer();
    };
    return url.endsWith('/api/organizations') ? res : claudeSite(url);
  });
  await assert.rejects(bg.pollClaude('alarm'), (err: unknown) => err instanceof TabFetchError && /redirected/.test(err.message));
  assert.equal(bodyRead, false);
  assertClaudeUntouched();
});

test('safari: Refresh with a stalled tab finishes and names the provider that failed', async () => {
  await withShortTabLimits(async () => {
    resetMockBrowser();
    seedClaude();
    resetSafari([tab(1, `${CLAUDE}/new`)], stalledSite);
    const response = await send({ kind: 'REFRESH_REQUESTED' });
    assert.equal(response?.kind, 'REFRESH_COMPLETE');
    assert.deepEqual(response?.kind === 'REFRESH_COMPLETE' ? response.failed : null, ['claude']);
    assertClaudeUntouched();
  });
});

// ── ChatGPT and Leonardo ───────────────────────────────────

test('safari: ChatGPT with no tab open keeps its stored reading as it is', async () => {
  resetMockBrowser();
  const stored = { provider: 'chatgpt', capturedAt: 5, estimated: false, shortWindow: { label: 'Chat', utilization: 10 } };
  mockLocal.data['chatgptSnapshot'] = stored;
  mockLocal.data['chatgptAuth'] = 'authenticated';
  resetSafari([]);
  assert.equal(await bg.recomputeChatGPTSnapshot(), 'no-tab');
  assert.deepEqual(mockLocal.data['chatgptSnapshot'], stored);
  assert.equal(mockLocal.data['chatgptAuth'], 'authenticated');
  assert.equal(mockLocal.data['siteTabState.chatgpt'], 'no-tab');
});

const LEO = 'https://app.leonardo.ai';
const LEO_GRAPHQL = 'https://api.leonardo.ai/v1/graphql';
const LEO_DETAILS = {
  data: {
    user_details: [
      { plan: 'APPRENTICE', subscriptionTokens: 3000, paidTokens: 0, rolloverTokens: 0, tokenRenewalDate: '2030-01-01T00:00:00Z' },
    ],
  },
};

test('safari: Leonardo reads its session through the tab, then the balance from the background', async () => {
  resetMockBrowser();
  const seen: { url: string; inTab: boolean }[] = [];
  resetSafari([tab(1, `${LEO}/`)], (url, init) => {
    const inTab = (globalThis as any).location?.origin === LEO && url.startsWith(LEO);
    seen.push({ url, inTab });
    if (url === `${LEO}/api/auth/get-session`) return siteResponse({ session: { accessToken: 'tok', cognitoSub: 'sub' } });
    if (url === LEO_GRAPHQL) {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer tok');
      return siteResponse(LEO_DETAILS);
    }
    return siteResponse({}, 404);
  });
  assert.equal(await bg.pollLeonardo('alarm'), 'fresh');
  assert.deepEqual(seen.map((s) => s.url), [`${LEO}/api/auth/get-session`, LEO_GRAPHQL]);
  assert.equal(safari.executes, 2); // the tab check and the session request
  assert.equal(mockLocal.data['leonardoAuth'], 'authenticated');
});

test('safari: Leonardo with a captured token still reads when its tab does not answer', async () => {
  await withShortTabLimits(async () => {
    resetMockBrowser();
    await g.browser.storage.session.set({ leonardoIdToken: 'tok', leonardoUserSub: 'sub' });
    resetSafari([tab(1, `${LEO}/`, { hangs: true })], (url) => (url === LEO_GRAPHQL ? siteResponse(LEO_DETAILS) : siteResponse({}, 404)));
    assert.equal(await bg.pollLeonardo('alarm'), 'fresh');
  });
});

test('safari: Leonardo with no token and a tab that does not answer is a failed read', async () => {
  await withShortTabLimits(async () => {
    resetMockBrowser();
    mockLocal.data['leonardoAuth'] = 'authenticated';
    resetSafari([tab(1, `${LEO}/`, { hangs: true })]);
    await assert.rejects(bg.pollLeonardo('alarm'), TabFetchError);
    assert.equal(mockLocal.data['leonardoAuth'], 'authenticated');
  });
});

test('safari: Leonardo with its tab open but no session clears the "open leonardo.ai" note', async () => {
  resetMockBrowser();
  resetSafari([]);
  assert.equal(await bg.pollLeonardo('alarm'), 'no-tab');
  assert.equal(mockLocal.data['siteTabState.leonardo'], 'no-tab');
  // The tab is open now; the site says there's no session (signed out) and no token was captured.
  resetSafari([tab(1, `${LEO}/`)], (url) => (url === `${LEO}/api/auth/get-session` ? siteResponse('null') : siteResponse({}, 404)));
  assert.equal(await bg.pollLeonardo('alarm'), 'no-credentials');
  assert.equal(mockLocal.data['siteTabState.leonardo'], undefined);
});

// ── Hardening ──────────────────────────────────────────────

test('safari: a provider id from a message never reaches Object.prototype', async () => {
  resetMockBrowser();
  resetSafari([]);
  for (const provider of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.deepEqual(await send({ kind: 'SITE_OPENED', provider }, { tab: { id: 1 } }), { kind: 'ACK' });
    assert.deepEqual(await send({ kind: 'SITE_ACTIVITY', provider }, { tab: { id: 1 } }), { kind: 'ACK' });
  }
  await settle();
  assert.equal(safari.queries, 0);
});

test('safari: a cached Claude org id that is not a UUID is dropped and fetched again', async () => {
  resetMockBrowser();
  mockLocal.data['claudeOrgId'] = { value: 'org-123', plan: 'Max', expiresAt: Date.now() + 60_000 };
  resetSafari([tab(1, `${CLAUDE}/new`)], claudeSite);
  assert.equal(await bg.pollClaude('alarm'), 'fresh');
  assert.equal((mockLocal.data['claudeOrgId'] as { value: string }).value, ORG);
  assert.ok(safari.requests.includes(`${CLAUDE}/api/organizations`));
});
