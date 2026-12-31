/**
 * Unit tests for visibility toggle logic in options-logic.ts.
 *
 * Run via `npm run test`.
 *
 * applyVisibilityToggle accepts injected storage setter and bridge sender,
 * making it straightforward to verify both without module-level mocking.
 */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';

// Install the chrome mock before any module that touches chrome.* loads.
// bridge.ts uses raw chrome.* calls (no polyfill), so this covers it.
import { installMockChrome } from '../__mocks__/chrome';
installMockChrome();

// Import only the pure logic module — no webextension-polyfill involved.
import {
  applyVisibilityToggle,
  applyVisibilityToggleFresh,
  escapeGoesBack,
  hashForRoute,
  navKeyFor,
  pressStep,
  providerStatusLine,
  readProblemText,
  reorderAnnouncement,
  routeFromHash,
  connectedCount,
  hasProviderPage,
  parentRoute,
  rowStatusLine,
  type SettingsRoute,
} from './options-logic';
import { PROVIDERS } from '../types';
import type { ProviderDiagnostics } from '../diagnostics-report';
import type { ProviderVisibilitySetting } from '../bridge-types';
import type { BridgeSendReason } from '../bridge';

// ── Helpers ──────────────────────────────────────────────────────

function makeNoopSetter(): (map: Record<string, ProviderVisibilitySetting>) => Promise<void> {
  return async () => { /* no-op */ };
}

function makeSpy(): { fn: (reason: BridgeSendReason) => void; calls: BridgeSendReason[] } {
  const calls: BridgeSendReason[] = [];
  return {
    fn: (reason) => { calls.push(reason); },
    calls,
  };
}

// ── Test 1: lastChangedAt is set close to Date.now() ────────────

test('applyVisibilityToggle: sets lastChangedAt to a timestamp near Date.now()', async () => {
  const before = Date.now();

  const result = await applyVisibilityToggle(
    'copilot',
    false,
    {},
    makeNoopSetter(),
    makeSpy().fn,
  );

  const after = Date.now();
  const entry = result['copilot'];
  assert.ok(entry, 'copilot entry should exist in returned map');
  assert.equal(entry.enabled, false, 'enabled flag should reflect the toggle argument');

  const ts = new Date(entry.lastChangedAt).getTime();
  // Whole seconds (C5), so the stamp is floored to the second.
  assert.match(entry.lastChangedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.ok(
    ts >= Math.floor(before / 1000) * 1000 && ts <= after + 5,
    `lastChangedAt (${entry.lastChangedAt}) should be between ${before} and ${after + 5}`,
  );
});

// ── Test 2: toggle calls bridge sender with reason "settings" ────

test('applyVisibilityToggle: calls sendBridge("settings") once per toggle', async () => {
  const spy = makeSpy();
  const noop = makeNoopSetter();

  await applyVisibilityToggle('cursor', true, {}, noop, spy.fn);
  await applyVisibilityToggle('copilot', false, {}, noop, spy.fn);

  assert.equal(spy.calls.length, 2, 'sendBridge should be called once per toggle');
  assert.equal(spy.calls[0], 'settings', 'first call reason should be "settings"');
  assert.equal(spy.calls[1], 'settings', 'second call reason should be "settings"');
});

// ── providerStatusLine / navKeyFor ───────────────────────────────


function diag(overrides: Partial<ProviderDiagnostics> = {}): ProviderDiagnostics {
  return {
    id: 'claude',
    name: 'Claude',
    enabled: true,
    readBy: 'extension',
    hasReading: true,
    readingAge: '3 min ago',
    signedOut: false,
    backoffActive: false,
    siteAccess: 'not-applicable',
    ...overrides,
  };
}

test('providerStatusLine: last read, or not yet', () => {
  assert.equal(providerStatusLine(diag()), 'Last read 3 min ago');
  assert.equal(providerStatusLine(diag({ hasReading: false, readingAge: null })), 'Not read yet');
});

test('providerStatusLine: Mac-read providers say so', () => {
  assert.equal(providerStatusLine(diag({ readBy: 'mac-app', readingAge: '2 h ago' })), 'Last read 2 h ago by the Mac app');
  // Mac app connected, pool not read: it isn't set up there.
  assert.equal(
    providerStatusLine(diag({ readBy: 'mac-app', hasReading: false, readingAge: null, macAppConnected: true })),
    'Not set up in the Mac app',
  );
  // No Mac app: say what's needed (the row adds the link).
  assert.equal(
    providerStatusLine(diag({ id: 'codex', readBy: 'mac-app', hasReading: false, readingAge: null, macAppConnected: false })),
    'Needs the Mac app',
  );
  assert.equal(
    providerStatusLine(diag({ id: 'grokBot', readBy: 'mac-app', hasReading: false, readingAge: null, macAppConnected: false })),
    'Needs the Mac app and Cursor',
  );
});

test('providerStatusLine: sign-out and rate-limit waits are added', () => {
  assert.equal(
    providerStatusLine(diag({ readingAge: '2 days ago', signedOut: true, backoffActive: true })),
    'Last read 2 days ago · Not signed in: open claude.ai and sign in',
  );
});

test('providerStatusLine: a failed last try names its first failing step; a read that worked adds nothing', () => {
  const read = (ok: boolean) => ({
    ok,
    age: '3 min ago',
    trigger: 'alarm',
    steps: [
      { step: 'consent', result: 'ok', ok: true },
      { step: 'quota', result: 'http-403', ok: false, detail: '88 ms' },
      { step: 'usage', result: 'http-500', ok: false },
    ],
  });
  assert.equal(providerStatusLine(diag({ lastRead: read(false) })), 'Last read 3 min ago · Not signed in: open claude.ai and sign in');
  assert.equal(providerStatusLine(diag({ lastRead: read(true) })), 'Last read 3 min ago');
});

test('navKeyFor: each route names the row that opened it', () => {
  assert.equal(navKeyFor({ kind: 'home' }), null);
  assert.equal(navKeyFor({ kind: 'provider', id: 'chatgpt' }), 'provider:chatgpt');
  assert.equal(navKeyFor({ kind: 'about' }), 'about');
  assert.equal(navKeyFor({ kind: 'report' }), 'report');
  assert.equal(navKeyFor({ kind: 'textSize' }), 'textSize');
});

// ── Status line: plain words, never step names ──────────────────

test('readProblemText: each failure kind gets plain words and the fix', () => {
  const cases: [string, string][] = [
    ['signed-out', 'Not signed in: open claude.ai and sign in'],
    ['http-401', 'Not signed in: open claude.ai and sign in'],
    ['http-403', 'Not signed in: open claude.ai and sign in'],
    ['no-tab', 'Open claude.ai in a tab so Tokenomics can read it'],
    ['no-access', 'Allow access to claude.ai'],
    ['backoff', 'Waiting after a rate limit'],
    ['http-429', 'Waiting after a rate limit'],
    ['network-error', 'Couldn’t reach claude.ai'],
    ['timeout', 'Couldn’t reach claude.ai'],
    ['bad-shape', 'Claude changed something; an update may be needed'],
    ['key-rejected', 'The API key was rejected'],
    ['http-500', 'Last check didn’t work'],
    ['error', 'Last check didn’t work'],
  ];
  for (const [result, text] of cases) assert.equal(readProblemText(result, 'claude'), text, result);
});

test('readProblemText: a page reader whose tab needs a reload says so', () => {
  assert.equal(readProblemText('needs-reload', 'suno'), 'Reload the suno.com tab so Tokenomics can read it');
});

test('readProblemText: providers without a site use their name', () => {
  assert.equal(readProblemText('network-error', 'copilot'), 'Couldn’t reach GitHub Copilot');
});

test('providerStatusLine: one line, no step names or result codes', () => {
  const line = providerStatusLine(
    diag({
      lastRead: { ok: false, age: '1 min ago', trigger: 'alarm', steps: [{ step: 'usage', result: 'http-403', ok: false }] },
      backoffActive: true,
    }),
  );
  assert.equal(line, 'Last read 3 min ago · Not signed in: open claude.ai and sign in');
  assert.doesNotMatch(line, /usage|http-|\(/);
});

test('providerStatusLine: a rate-limit wait without a failed trace', () => {
  assert.equal(providerStatusLine(diag({ backoffActive: true })), 'Last read 3 min ago · Waiting after a rate limit');
});

// ── Routes ───────────────────────────────────────────────────────

test('routes: every page round-trips through its hash; unknown hashes are the top level', () => {
  const routes: SettingsRoute[] = [
    { kind: 'home' },
    { kind: 'connections' },
    { kind: 'provider', id: 'chatgpt' },
    { kind: 'provider', id: 'elevenlabs' },
    { kind: 'provider', id: 'leonardo' },
    { kind: 'textSize' },
    { kind: 'color' },
    { kind: 'about' },
    { kind: 'report' },
  ];
  for (const route of routes) assert.deepEqual(routeFromHash(hashForRoute(route)), route);
  assert.equal(hashForRoute({ kind: 'connections' }), '#connections');
  assert.equal(hashForRoute({ kind: 'provider', id: 'chatgpt' }), '#provider/chatgpt');
  assert.equal(hashForRoute({ kind: 'textSize' }), '#text-size');
  assert.equal(hashForRoute({ kind: 'color' }), '#color');
  for (const junk of ['', '#', '#nope', '#provider/', '#provider/notreal', '#provider/claude/x']) {
    assert.deepEqual(routeFromHash(junk), { kind: 'home' }, junk);
  }
});

test('routes: every provider has a page; a company page has one per company; unknown ones fall back', () => {
  for (const id of ['claude', 'geminiConsumer', 'grok', 'codex', 'suno'] as const) {
    assert.deepEqual(routeFromHash(`#provider/${id}`), { kind: 'provider', id }, id);
  }
  assert.deepEqual(routeFromHash('#company/openai'), { kind: 'company', key: 'openai' });
  assert.deepEqual(routeFromHash('#company/nope'), { kind: 'connections' });
  assert.equal(hashForRoute({ kind: 'company', key: 'xai' }), '#company/xai');
  assert.deepEqual(parentRoute({ kind: 'company', key: 'google' }), { kind: 'connections' });
});

test('routes: Back from a provider page goes to AI Connections; everything else to Settings', () => {
  assert.deepEqual(parentRoute({ kind: 'provider', id: 'chatgpt' }), { kind: 'connections' });
  assert.deepEqual(parentRoute({ kind: 'connections' }), { kind: 'home' });
  assert.deepEqual(parentRoute({ kind: 'about' }), { kind: 'home' });
  assert.equal(parentRoute({ kind: 'home' }), null);
  assert.equal(navKeyFor({ kind: 'connections' }), 'connections');
});

// ── Which providers get a page ───────────────────────────────────

test('provider pages: every provider has one', () => {
  assert.deepEqual(PROVIDERS.filter(hasProviderPage), [...PROVIDERS]);
});

// ── Connected count ──────────────────────────────────────────────

test('connectedCount: providers with a usable reading now, hidden ones included', () => {
  assert.equal(connectedCount([]), 0);
  assert.equal(
    connectedCount([
      { hasReading: true, signedOut: false },
      { hasReading: true, signedOut: false },
      { hasReading: true, signedOut: true }, // reading kept, but signed out since
      { hasReading: false, signedOut: false }, // never read
    ]),
    2,
  );
});

// ── Row status with Safari site access ───────────────────────────

test('rowStatusLine: site access first, then the usual status', () => {
  assert.equal(rowStatusLine(diag(), 'ok'), 'Last read 3 min ago');
  assert.equal(rowStatusLine(diag({ id: 'grok' }), 'missing'), 'Allow access to grok.com');
  assert.equal(
    rowStatusLine(diag({ id: 'grok', hasReading: false, readingAge: null }), 'blocked'),
    'Blocked in Safari: allow grok.com in Safari › Settings › Websites',
  );
});

// ── Escape ───────────────────────────────────────────────────────

test('escapeGoesBack: radios, buttons and switches never hold it up', () => {
  assert.equal(escapeGoesBack({ tagName: 'INPUT', type: 'radio', value: 'compact' }), true);
  assert.equal(escapeGoesBack({ tagName: 'INPUT', type: 'checkbox', value: 'on' }), true);
  assert.equal(escapeGoesBack({ tagName: 'BUTTON', value: '' }), true);
  assert.equal(escapeGoesBack(null), true);
});

test('escapeGoesBack: a text field with typing in it keeps Escape; an empty one does not', () => {
  assert.equal(escapeGoesBack({ tagName: 'INPUT', type: 'password', value: 'sk_half_pasted' }), false);
  assert.equal(escapeGoesBack({ tagName: 'INPUT', type: 'password', value: '' }), true);
  assert.equal(escapeGoesBack({ tagName: 'INPUT', type: 'text', value: 'x' }), false);
  assert.equal(escapeGoesBack({ tagName: 'TEXTAREA', value: 'x' }), false);
  assert.equal(escapeGoesBack({ tagName: 'TEXTAREA', value: 'report', readOnly: true }), true, 'the read-only report');
  assert.equal(escapeGoesBack({ tagName: 'DIV', isContentEditable: true }), false);
});

// ── Drag ─────────────────────────────────────────────────────────

test('pressStep: a press only becomes a drag while the button is held and the pointer moved', () => {
  const press = { pointerId: 1, y: 100 };
  assert.equal(pressStep(press, { pointerId: 1, buttons: 1, clientY: 102 }), 'wait');
  assert.equal(pressStep(press, { pointerId: 1, buttons: 1, clientY: 105 }), 'start');
  assert.equal(pressStep(press, { pointerId: 1, buttons: 1, clientY: 95 }), 'start');
});

test('pressStep: moving back over the row with no button held cancels, never drags', () => {
  // Pressed, slid off sideways, released elsewhere: the next move has no button.
  assert.equal(pressStep({ pointerId: 1, y: 100 }, { pointerId: 1, buttons: 0, clientY: 300 }), 'cancel');
  // A secondary button alone isn't a drag either.
  assert.equal(pressStep({ pointerId: 1, y: 100 }, { pointerId: 1, buttons: 2, clientY: 300 }), 'cancel');
});

test('pressStep: another pointer does not move or cancel the press', () => {
  assert.equal(pressStep({ pointerId: 1, y: 100 }, { pointerId: 2, buttons: 0, clientY: 300 }), 'wait');
});

// ── Reorder announcement ─────────────────────────────────────────

test('reorderAnnouncement: name, position and count', () => {
  assert.equal(reorderAnnouncement('Claude', ['codex', 'gemini', 'claude', 'chatgpt'], 'claude'), 'Claude, position 3 of 4');
});

// ── Visibility saved over fresh storage ──────────────────────────

test('applyVisibilityToggleFresh: a toggle before the page loaded keeps the stored settings', async () => {
  const stored: Record<string, ProviderVisibilitySetting> = {
    udio: { enabled: false, lastChangedAt: '2026-12-01T00:00:00Z' },
    suno: { enabled: false, lastChangedAt: '2026-12-01T00:00:00Z' },
  };
  let written: Record<string, ProviderVisibilitySetting> | null = null;
  const sends: BridgeSendReason[] = [];
  const result = await applyVisibilityToggleFresh(
    'grok',
    false,
    async () => stored,
    async (map) => {
      written = map;
    },
    (reason) => sends.push(reason),
  );
  assert.equal(result['udio']?.enabled, false);
  assert.equal(result['suno']?.enabled, false);
  assert.equal(result['grok']?.enabled, false);
  assert.deepEqual(written, result);
  assert.deepEqual(sends, ['settings']);
});

test('applyVisibilityToggleFresh: two quick toggles both survive (each load waits for the save before it)', async () => {
  let stored: Record<string, ProviderVisibilitySetting> = {};
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const load = async () => {
    await tick();
    return { ...stored };
  };
  const save = async (map: Record<string, ProviderVisibilitySetting>) => {
    await tick();
    stored = { ...map };
  };
  await Promise.all([
    applyVisibilityToggleFresh('grok', false, load, save, () => undefined),
    applyVisibilityToggleFresh('udio', false, load, save, () => undefined),
  ]);
  assert.equal(stored['grok']?.enabled, false);
  assert.equal(stored['udio']?.enabled, false, 'the second save kept the first');
});

test('applyVisibilityToggleFresh: a failed save does not block the next one', async () => {
  let stored: Record<string, ProviderVisibilitySetting> = {};
  const failing = applyVisibilityToggleFresh('grok', false, async () => ({}), async () => Promise.reject(new Error('quota')), () => undefined);
  await assert.rejects(failing);
  await applyVisibilityToggleFresh('udio', false, async () => ({ ...stored }), async (m) => void (stored = m), () => undefined);
  assert.equal(stored['udio']?.enabled, false);
});

// ── Status line and the three read outcomes ─────────────────────

function summary(outcome: 'ok' | 'failed' | 'not-attempted', steps: { step: string; result: string; ok?: boolean }[]) {
  return { ok: outcome === 'ok', outcome, age: '1 min ago', trigger: 'alarm', steps };
}

test('status: a read stopped at an actionable gate says what to do', () => {
  const noTab = summary('not-attempted', [{ step: 'tab', result: 'no-tab', ok: true }]);
  assert.equal(providerStatusLine(diag({ lastRead: noTab })), 'Last read 3 min ago · Open claude.ai in a tab so Tokenomics can read it');
  const noAccess = summary('not-attempted', [{ step: 'access', result: 'no-access', ok: true }]);
  assert.equal(
    providerStatusLine(diag({ lastRead: noAccess, siteAccess: 'missing' })),
    'Last read 3 min ago · Allow access to claude.ai',
  );
  const backoff = summary('not-attempted', [{ step: 'backoff', result: 'backoff', ok: true }]);
  assert.equal(providerStatusLine(diag({ lastRead: backoff, backoffActive: true })), 'Last read 3 min ago · Waiting after a rate limit');
});

test('status: a gate that no longer holds says nothing', () => {
  const backoff = summary('not-attempted', [{ step: 'backoff', result: 'backoff', ok: true }]);
  assert.equal(providerStatusLine(diag({ lastRead: backoff, backoffActive: false })), 'Last read 3 min ago');
  const noAccess = summary('not-attempted', [{ step: 'access', result: 'no-access', ok: true }]);
  assert.equal(providerStatusLine(diag({ lastRead: noAccess, siteAccess: 'granted' })), 'Last read 3 min ago');
  const noConsent = summary('not-attempted', [{ step: 'consent', result: 'no-consent', ok: true }]);
  assert.equal(providerStatusLine(diag({ lastRead: noConsent })), 'Last read 3 min ago');
});

test('status: behind a non-actionable gate, a failed last attempt still shows its problem', () => {
  const noConsent = summary('not-attempted', [{ step: 'consent', result: 'no-consent', ok: true }]);
  const failed = summary('failed', [{ step: 'usage', result: 'network-error', ok: false }]);
  assert.equal(providerStatusLine(diag({ lastRead: noConsent, lastAttempt: failed })), 'Last read 3 min ago · Couldn’t reach claude.ai');
});

test('status: a tolerated failure is not a problem', () => {
  // read-trace marks tolerated steps ok in the summary.
  const ok = summary('ok', [
    { step: 'subscriptions', result: 'http-403', ok: true },
    { step: 'usage', result: 'ok', ok: true },
  ]);
  assert.equal(providerStatusLine(diag({ lastRead: ok })), 'Last read 3 min ago');
});

test('status: a failed last read gives its plain-language problem', () => {
  const failed = summary('failed', [{ step: 'parse', result: 'bad-shape', ok: false }]);
  assert.equal(providerStatusLine(diag({ lastRead: failed })), 'Last read 3 min ago · Claude changed something; an update may be needed');
});

test('status: a provider never used reads calmly as "Not signed in"', () => {
  const never = { hasReading: false, readingAge: null };
  assert.equal(providerStatusLine(diag({ ...never, signedOut: true })), 'Not signed in');
  const noCreds = summary('not-attempted', [{ step: 'credentials', result: 'no-credentials', ok: true }]);
  assert.equal(providerStatusLine(diag({ ...never, lastRead: noCreds })), 'Not signed in');
  const unauthorized = summary('failed', [{ step: 'usage', result: 'http-401', ok: false }]);
  assert.equal(providerStatusLine(diag({ ...never, lastRead: unauthorized })), 'Not signed in');
  assert.equal(providerStatusLine(diag({ ...never })), 'Not read yet');
});

test('status: signed out after a past reading asks them to sign in again', () => {
  const unauthorized = summary('failed', [{ step: 'usage', result: 'http-401', ok: false }]);
  assert.equal(
    providerStatusLine(diag({ readingAge: '2 days ago', lastRead: unauthorized })),
    'Last read 2 days ago · Not signed in: open claude.ai and sign in',
  );
});

test('routes: a pool opened from its company page goes back there', () => {
  const route = { kind: 'provider', id: 'chatgpt', from: 'openai' } as const;
  assert.equal(hashForRoute(route), '#company/openai/chatgpt');
  assert.deepEqual(routeFromHash('#company/openai/chatgpt'), route);
  assert.deepEqual(parentRoute(route), { kind: 'company', key: 'openai' });
  assert.deepEqual(routeFromHash('#company/openai/nope'), { kind: 'company', key: 'openai' });
  assert.deepEqual(routeFromHash('#company/nope/chatgpt'), { kind: 'connections' });
});
