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
import { applyVisibilityToggle, navKeyFor, providerStatusLine } from './options-logic';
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
  assert.equal(
    providerStatusLine(diag({ readBy: 'mac-app', hasReading: false, readingAge: null })),
    'Read by the Mac app, no reading yet',
  );
});

test('providerStatusLine: sign-out and rate-limit waits are added', () => {
  assert.equal(
    providerStatusLine(diag({ readingAge: '2 days ago', signedOut: true, backoffActive: true })),
    'Last read 2 days ago · Signed out · Waiting after a rate limit',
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
  assert.equal(providerStatusLine(diag({ lastRead: read(false) })), 'Last read 3 min ago · Last try failed at quota (http-403)');
  assert.equal(providerStatusLine(diag({ lastRead: read(true) })), 'Last read 3 min ago');
});

test('navKeyFor: each route names the row that opened it', () => {
  assert.equal(navKeyFor({ kind: 'home' }), null);
  assert.equal(navKeyFor({ kind: 'provider', id: 'chatgpt' }), 'provider:chatgpt');
  assert.equal(navKeyFor({ kind: 'about' }), 'about');
  assert.equal(navKeyFor({ kind: 'report' }), 'report');
  assert.equal(navKeyFor({ kind: 'textSize' }), 'textSize');
});
