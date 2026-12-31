/**
 * Unit tests for popup-logic.ts — buildVisibleProviders and helpers.
 *
 * Run via `npm run test`.
 */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  buildVisibleProviders,
  bridgeWindowToWindowUsage,
  WEB_PROVIDERS,
  SIGN_IN,
  COUNT_LOCALLY,
  siteFor,
  tabWaitCta,
  tabWaitEmptyCopy,
  tabWaitNote,
  rotationDegrees,
  settleDurationMs,
  REFRESH_TURN_MS,
  displayMenuFit,
  MENU_ANCHOR_GAP_PX,
  MENU_EDGE_MARGIN_PX,
  POPUP_MAX_HEIGHT_PX,
} from './popup-logic';
import type { BridgeSnapshot } from '../bridge-types';
import { PROVIDERS } from '../types';
import type { ProviderUsageSnapshot } from '../snapshot';

// ── Empty-state coverage guard ───────────────────────────────────
// Every web provider must have an empty-state path that points at the BROWSER
// (SIGN_IN) or the local-counter site (COUNT_LOCALLY). Without this, a newly
// added web reader silently falls through to the wrong "install the menu bar
// app" fallback in EmptyState — the bug that hid Grok/ElevenLabs/Gemini/Leonardo.
test('signInCoversAllWebProviders: every web provider has a web empty state', () => {
  const missing = WEB_PROVIDERS.filter(
    (id) => SIGN_IN[id] === undefined && COUNT_LOCALLY[id] === undefined,
  );
  assert.deepEqual(
    missing,
    [],
    `Web providers missing a SIGN_IN/COUNT_LOCALLY entry (they'd wrongly show "install the menu bar app"): ${missing.join(', ')}`,
  );
});

// ── Helpers ──────────────────────────────────────────────────────

function makeWebSnapshot(provider: string, capturedAtMs: number): ProviderUsageSnapshot {
  return {
    provider: provider as ProviderUsageSnapshot['provider'],
    shortWindow: {
      label: '5h',
      utilization: 50,
      resetsAt: '2026-05-14T23:00:00.000Z',
      windowDurationSec: 18000,
    },
    longWindow: null,
    extras: {},
    planLabel: 'Pro',
    capturedAt: capturedAtMs,
    estimated: false,
  };
}

function makeNativeSnapshot(provider: string, capturedAtISO: string): BridgeSnapshot {
  return {
    provider,
    capturedAt: capturedAtISO,
    shortWindow: {
      label: '5h',
      utilization: 0.6,
      resetsAt: '2026-05-14T23:00:00.000Z',
      windowDurationSec: 18000,
    },
    longWindow: null,
    planLabel: 'Business',
  };
}

// ── Test 1: timestamp resolution — native wins when newer ────────

test('buildVisibleProviders: native snapshot wins when capturedAt is later than web', () => {
  const T0_ms = 1_747_248_000_000; // earlier
  const T1_iso = '2026-05-14T19:00:00.000Z'; // later (1_747_252_800_000 ms)

  const webSnap = makeWebSnapshot('claude', T0_ms);
  const nativeSnap = makeNativeSnapshot('claude', T1_iso);

  const result = buildVisibleProviders({
    visibility: {},
    webSnapshots: { claude: webSnap },
    nativeSnapshots: { claude: nativeSnap },
  });

  const claudeEntry = result.find((e) => e.providerId === 'claude');
  assert.ok(claudeEntry, 'claude entry should be present');
  assert.equal(claudeEntry.source, 'native', 'native should win when its capturedAt is later');
  assert.equal(claudeEntry.nativeSnapshot, nativeSnap);
  assert.equal(claudeEntry.webSnapshot, webSnap);
});

// ── Test 2: timestamp resolution — web wins when newer ──────────

test('buildVisibleProviders: web snapshot wins when capturedAt is later than native', () => {
  const T0_iso = '2026-05-14T17:00:00.000Z'; // earlier  (1778778000000 ms)
  const T1_ms = 1_778_788_800_000; // 2026-05-14T20:00:00Z — later

  const webSnap = makeWebSnapshot('claude', T1_ms);
  const nativeSnap = makeNativeSnapshot('claude', T0_iso);

  const result = buildVisibleProviders({
    visibility: {},
    webSnapshots: { claude: webSnap },
    nativeSnapshots: { claude: nativeSnap },
  });

  const claudeEntry = result.find((e) => e.providerId === 'claude');
  assert.ok(claudeEntry, 'claude entry should be present');
  assert.equal(claudeEntry.source, 'web', 'web should win when its capturedAt is later');
});

// ── Test 3: visibility map — disabled provider omitted ──────────

test('buildVisibleProviders: provider with enabled=false is omitted', () => {
  const result = buildVisibleProviders({
    visibility: {
      midjourney: { enabled: false, lastChangedAt: '2026-05-14T18:00:00.000Z' },
    },
    webSnapshots: { midjourney: makeWebSnapshot('midjourney', Date.now()) },
    nativeSnapshots: {},
  });

  const mjEntry = result.find((e) => e.providerId === 'midjourney');
  assert.equal(mjEntry, undefined, 'disabled provider should be omitted from the list');
});

// ── Test 4: empty-state for visible-but-no-data web providers ───

test('buildVisibleProviders: visible web provider with no data appears with snapshot=null', () => {
  const result = buildVisibleProviders({
    visibility: {
      claude: { enabled: true, lastChangedAt: '2026-05-14T18:00:00.000Z' },
    },
    webSnapshots: {}, // no data
    nativeSnapshots: {},
  });

  const claudeEntry = result.find((e) => e.providerId === 'claude');
  assert.ok(claudeEntry, 'claude entry should be present even with no data');
  assert.equal(claudeEntry.webSnapshot, null, 'webSnapshot should be null when no data');
  assert.equal(claudeEntry.nativeSnapshot, null, 'nativeSnapshot should be null when no data');
  assert.equal(claudeEntry.source, 'web', 'source defaults to web for web providers with no data');
});

// ── Test 5: native-only provider absent when no native data ─────

test('buildVisibleProviders: native-only provider with no data is omitted', () => {
  const result = buildVisibleProviders({
    visibility: {
      copilot: { enabled: true, lastChangedAt: '2026-05-14T18:00:00.000Z' },
    },
    webSnapshots: {},
    nativeSnapshots: {}, // no copilot data from bridge
  });

  const copilotEntry = result.find((e) => e.providerId === 'copilot');
  assert.equal(copilotEntry, undefined, 'native-only provider with no data should be omitted');
});

// ── Test 6: native-only provider present when bridge has data ───

test('buildVisibleProviders: native-only provider appears when bridge has data', () => {
  const result = buildVisibleProviders({
    visibility: {},
    webSnapshots: {},
    nativeSnapshots: {
      copilot: makeNativeSnapshot('copilot', '2026-05-14T18:00:00.000Z'),
    },
  });

  const copilotEntry = result.find((e) => e.providerId === 'copilot');
  assert.ok(copilotEntry, 'copilot entry should appear when bridge provides data');
  assert.equal(copilotEntry.source, 'native');
});

// ── Test 7: ordering — default follows the Mac-aligned PROVIDERS order; saved order wins ──

test('buildVisibleProviders: default order mirrors the Mac app (PROVIDERS order)', () => {
  const args = {
    visibility: {},
    webSnapshots: {
      claude: makeWebSnapshot('claude', Date.now()),
      midjourney: makeWebSnapshot('midjourney', Date.now()),
    },
    nativeSnapshots: {
      copilot: makeNativeSnapshot('copilot', '2026-05-14T18:00:00.000Z'),
      cursor: makeNativeSnapshot('cursor', '2026-05-14T18:00:00.000Z'),
    },
  };
  const ids = buildVisibleProviders(args).map((e) => e.providerId as string);
  const rank = (id: string) => (PROVIDERS as readonly string[]).indexOf(id);
  const defaults = ids.filter((id) => ['claude', 'midjourney', 'copilot', 'cursor'].includes(id));
  assert.deepEqual(defaults, [...defaults].sort((a, b) => rank(a) - rank(b)));
  assert.ok(ids.indexOf('copilot') < ids.indexOf('midjourney'), 'native copilot sits before midjourney, as on the Mac');

  const reordered = buildVisibleProviders({ ...args, order: ['midjourney', 'cursor'] }).map((e) => e.providerId as string);
  assert.equal(reordered[0], 'midjourney');
  assert.ok(reordered.indexOf('cursor') < reordered.indexOf('claude'));
});

// ── Test 8: bridgeWindowToWindowUsage multiplies utilization ────

test('bridgeWindowToWindowUsage: converts 0-1 utilization to 0-100', () => {
  const bridgeWindow = {
    label: '5h',
    utilization: 0.42,
    resetsAt: '2026-05-14T23:00:00.000Z',
    windowDurationSec: 18000,
  };

  const result = bridgeWindowToWindowUsage(bridgeWindow);
  assert.ok(
    Math.abs(result.utilization - 42) < 0.01,
    `Expected ~42, got ${result.utilization}`,
  );
  assert.equal(result.label, bridgeWindow.label);
  assert.equal(result.resetsAt, bridgeWindow.resetsAt);
  assert.equal(result.windowDurationSec, bridgeWindow.windowDurationSec);
});

// ── ChatGPT (web) and Codex CLI (native) are separate meters ─────

test('buildVisibleProviders: newer Codex CLI reading never replaces the ChatGPT web reading', () => {
  const result = buildVisibleProviders({
    visibility: {},
    webSnapshots: { chatgpt: makeWebSnapshot('chatgpt', 1_747_248_000_000) },
    // Newer than the web reading — used to win and show Codex CLI numbers under ChatGPT.
    nativeSnapshots: { codex: makeNativeSnapshot('codex', '2026-05-14T19:00:00.000Z') },
    order: undefined,
  });

  const chatgpt = result.find((v) => v.providerId === 'chatgpt');
  const codex = result.find((v) => v.providerId === 'codex');

  assert.equal(chatgpt?.source, 'web');
  assert.equal(chatgpt?.webSnapshot?.provider, 'chatgpt');
  assert.equal(chatgpt?.nativeSnapshot, null);

  assert.equal(codex?.source, 'native');
  assert.equal(codex?.webSnapshot, null);
  assert.equal(codex?.nativeSnapshot?.provider, 'codex');
});

test('buildVisibleProviders: Codex CLI is omitted until the Mac sends it; ChatGPT stays', () => {
  const result = buildVisibleProviders({
    visibility: {},
    webSnapshots: {},
    nativeSnapshots: {},
    order: undefined,
  });
  assert.ok(result.some((v) => v.providerId === 'chatgpt'));
  assert.ok(!result.some((v) => v.providerId === 'codex'));
});

import { formatTimeUntilReset } from '../snapshot';

test('override + showsResetWithOverride → usage line with a live countdown (Copilot AI credits)', () => {
  const now = Date.UTC(2026, 10, 30, 21, 20);
  const w = bridgeWindowToWindowUsage({
    label: 'AI Credits', utilization: 0.002, resetsAt: '2026-12-01T00:00:00Z', windowDurationSec: 2592000,
    sublabelOverride: '3 / 1,500 credits used', showsResetWithOverride: true,
  });
  assert.equal(formatTimeUntilReset(w, now), '3 / 1,500 credits used · resets in 2h 40m');
  // Without the flag the override stands alone, as before.
  assert.equal(formatTimeUntilReset({ ...w, showsResetWithOverride: false }, now), '3 / 1,500 credits used');
});

import { memberHasNothingCurrent } from './popup-logic';

test('Codex CLI with no recent session (Mac "no date" reset) has nothing current; a live window does', () => {
  const none = { provider: 'codex', capturedAt: '2026-11-30T21:00:00Z', planLabel: 'Free', longWindow: null,
    shortWindow: { label: 'Monthly', utilization: 0, resetsAt: '4001-01-01T00:00:00Z', windowDurationSec: 2592000, sublabelOverride: 'No recent Codex session' } };
  assert.equal(memberHasNothingCurrent(none), true);
  const live = { ...none, shortWindow: { ...none.shortWindow, resetsAt: '2026-12-01T03:00:00Z', sublabelOverride: undefined } };
  assert.equal(memberHasNothingCurrent(live), false);
});

// ── C2: the banner never says "connected" while the Mac refuses the sync ──

import { bridgeBannerKind } from './popup-logic';

test('bridgeBannerKind: host ok:false after the last success → hostError, not connected', () => {
  const now = 10_000_000;
  const base = { lastBridgeSchemaVersion: 1, lastMacAppVersion: '2.10.5', status: [] };
  assert.equal(bridgeBannerKind(null, now), null);
  assert.equal(bridgeBannerKind({ ...base, lastSuccessAt: null }, now), 'note');
  assert.equal(bridgeBannerKind({ ...base, lastSuccessAt: now - 1000 }, now), 'connected');
  assert.equal(
    bridgeBannerKind({ ...base, lastSuccessAt: null, lastHostError: { at: now - 1000, message: 'decode failed' } }, now),
    'hostError',
  );
  assert.equal(
    bridgeBannerKind({ ...base, lastSuccessAt: now - 2000, lastHostError: { at: now - 1000, message: 'x' } }, now),
    'hostError',
  );
  // A success after the error wins.
  assert.equal(
    bridgeBannerKind({ ...base, lastSuccessAt: now - 500, lastHostError: { at: now - 1000, message: 'x' } }, now),
    'connected',
  );
  assert.equal(
    bridgeBannerKind({ ...base, lastSuccessAt: now - 500, status: [{ ts: now, level: 'error', message: 'x' }] }, now),
    'unstable',
  );
});

// ── D1: signed out looks signed out ──

test('D1: provider with unauthenticated auth shows the sign-in state, not its old reading', () => {
  const list = buildVisibleProviders({
    visibility: {},
    webSnapshots: { claude: makeWebSnapshot('claude', Date.now()) as ProviderUsageSnapshot },
    nativeSnapshots: {},
    signedOut: new Set(['claude']),
  });
  const claude = list.find((vp) => vp.providerId === 'claude');
  assert.ok(claude);
  assert.equal(claude.webSnapshot, null, 'old numbers must not be shown');
  assert.equal(claude.signedOut, true);
  const grok = list.find((vp) => vp.providerId === 'grok');
  assert.equal(grok?.signedOut, false);
});

// ── X3-5: Refresh says what it couldn't read ──

import { refreshNotice } from './popup-logic';

test('X3-5: refresh notice names the providers that failed, and says nothing on success', () => {
  const name = (id: string) => ({ udio: 'Udio', grok: 'Grok' } as Record<string, string>)[id] ?? id;
  assert.equal(refreshNotice({ kind: 'REFRESH_COMPLETE' }, name), null);
  assert.equal(refreshNotice({ kind: 'REFRESH_COMPLETE', failed: [] }, name), null);
  assert.equal(refreshNotice({ kind: 'REFRESH_COMPLETE', failed: ['udio', 'grok'] }, name), 'Couldn’t refresh Udio, Grok');
  assert.equal(refreshNotice({ kind: 'REFRESH_FAILED', error: 'x' }, name), 'Couldn’t refresh');
  assert.equal(refreshNotice(undefined, name), 'Couldn’t refresh');
  assert.match(refreshNotice({ kind: 'REFRESH_BACKOFF', until: Date.now() + 60_000 }, name) ?? '', /^Rate-limited until /);
});

// ── C3: "Mac app isn't running" is not "connected", and its numbers aren't live ──

import { liveNativeSnapshots } from './popup-logic';

test('C3: banner says the Mac app is not running only when the host says so', () => {
  const now = 10_000_000;
  const base = { lastSuccessAt: now - 1000, lastBridgeSchemaVersion: 1, lastMacAppVersion: '2.10.6', status: [] };
  assert.equal(bridgeBannerKind({ ...base, macAppRunning: false }, now), 'macNotRunning');
  assert.equal(bridgeBannerKind({ ...base, macAppRunning: true }, now), 'connected');
  assert.equal(bridgeBannerKind({ ...base, macAppRunning: null }, now), 'connected', 'older host: unchanged');
  assert.equal(bridgeBannerKind(base, now), 'connected', 'field absent: unchanged');
  assert.equal(bridgeBannerKind({ ...base, lastSuccessAt: null, macAppRunning: false }, now), 'note');
});

test('C3: native snapshots are hidden while the Mac app is not running', () => {
  const snaps = { codex: makeNativeSnapshot('codex', new Date().toISOString()) };
  const base = { lastSuccessAt: 1, lastBridgeSchemaVersion: 1, lastMacAppVersion: null, status: [] };
  assert.deepEqual(liveNativeSnapshots({ ...base, macAppRunning: false }, snaps), {});
  assert.equal(liveNativeSnapshots({ ...base, macAppRunning: true }, snaps), snaps);
  assert.equal(liveNativeSnapshots(base, snaps), snaps);
  assert.equal(liveNativeSnapshots(null, snaps), snaps);
  const list = buildVisibleProviders({
    visibility: {},
    webSnapshots: {},
    nativeSnapshots: liveNativeSnapshots({ ...base, macAppRunning: false }, snaps),
  });
  assert.equal(list.some((vp) => vp.providerId === 'codex'), false);
});

// ── R1: no menu-bar app on this Mac is "works on its own", not "open the Mac app" ──

test('R1: no mac-side file (Safari-only or uninstalled) reads as the neutral note', () => {
  const now = 10_000_000;
  const base = { lastSuccessAt: now - 1000, lastBridgeSchemaVersion: 1, lastMacAppVersion: 'unknown', status: [] };
  assert.equal(bridgeBannerKind({ ...base, macAppRunning: false, macAppPresent: false }, now), 'note');
  // Still hides any stored native readings: nothing is live.
  const snaps = { codex: makeNativeSnapshot('codex', new Date().toISOString()) };
  assert.deepEqual(liveNativeSnapshots({ ...base, macAppRunning: false, macAppPresent: false }, snaps), {});
});

test('R1: installed but quit (stale heartbeat) keeps the "not running" warning', () => {
  const now = 10_000_000;
  const base = { lastSuccessAt: now - 1000, lastBridgeSchemaVersion: 1, lastMacAppVersion: '2.10.6', status: [] };
  assert.equal(bridgeBannerKind({ ...base, macAppRunning: false, macAppPresent: true }, now), 'macNotRunning');
});

test('R1: fresh heartbeat reads as connected', () => {
  const now = 10_000_000;
  const base = { lastSuccessAt: now - 1000, lastBridgeSchemaVersion: 1, lastMacAppVersion: '2.10.6', status: [] };
  assert.equal(bridgeBannerKind({ ...base, macAppRunning: true, macAppPresent: true }, now), 'connected');
});

test('R1: a host without macAppPresent falls back on the "unknown" version', () => {
  const now = 10_000_000;
  const base = { lastSuccessAt: now - 1000, lastBridgeSchemaVersion: 1, status: [] };
  // Older Safari handler with no mac-side.json: version "unknown".
  assert.equal(bridgeBannerKind({ ...base, lastMacAppVersion: 'unknown', macAppRunning: false }, now), 'note');
  assert.equal(
    bridgeBannerKind({ ...base, lastMacAppVersion: 'unknown', macAppRunning: false, macAppPresent: null }, now),
    'note',
  );
  // Older host with the file there: a real version, so the warning stays.
  assert.equal(bridgeBannerKind({ ...base, lastMacAppVersion: '2.10.6', macAppRunning: false }, now), 'macNotRunning');
});

// ── Safari: waiting for the site's tab ──────────────────────────

test('tab-wait copy names the site and provider, and never says "sign in"', () => {
  assert.equal(
    tabWaitEmptyCopy('no-tab', 'Claude', 'claude.ai'),
    'In Safari, Tokenomics reads your Claude usage from an open claude.ai tab. Open claude.ai to see it here.',
  );
  assert.equal(
    tabWaitEmptyCopy('needs-reload', 'Claude', 'claude.ai'),
    'Reload your claude.ai tab so Tokenomics can read your Claude usage.',
  );
  assert.equal(tabWaitNote('no-tab', 'chatgpt.com'), 'Open chatgpt.com to update this reading.');
  assert.equal(tabWaitNote('needs-reload', 'leonardo.ai'), 'Reload your leonardo.ai tab to update this reading.');
});

test('every tab-read provider has a site to open', () => {
  for (const id of ['claude', 'chatgpt', 'midjourney', 'grok', 'perplexity', 'udio', 'leonardo'] as const) {
    assert.ok(siteFor(id), id);
  }
});

test('tab-wait button: opens the site with no tab, reloads the tab that needs it', () => {
  assert.equal(tabWaitCta('no-tab', 'claude.ai'), 'Open claude.ai →');
  assert.equal(tabWaitCta('needs-reload', 'claude.ai'), 'Reload claude.ai tab');
});

// ── Refresh arrow spin ───────────────────────────────────────────

test('rotationDegrees reads the angle off a computed transform', () => {
  assert.equal(rotationDegrees('none'), 0);
  assert.equal(rotationDegrees(''), 0);
  assert.equal(rotationDegrees('matrix(1, 0, 0, 1, 0, 0)'), 0);
  assert.ok(Math.abs(rotationDegrees('matrix(0, 1, -1, 0, 0, 0)') - 90) < 1e-9);
  assert.ok(Math.abs(rotationDegrees('matrix(-1, 0, 0, -1, 0, 0)') - 180) < 1e-9);
  // Past half a turn atan2 goes negative; it must come back as 270, not -90.
  assert.ok(Math.abs(rotationDegrees('matrix(0, -1, 1, 0, 0, 0)') - 270) < 1e-9);
  assert.equal(rotationDegrees('matrix(NaN, 0, 0, 1, 0, 0)'), 0);
  assert.equal(rotationDegrees('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)'), 0);
});

test('settleDurationMs: a just-started spin still eases through a whole turn', () => {
  assert.ok(settleDurationMs(0) >= REFRESH_TURN_MS);
});

test('settleDurationMs shrinks with the turn left, reaching 0 upright', () => {
  assert.ok(settleDurationMs(90) > settleDurationMs(270));
  assert.ok(settleDurationMs(270) > 0);
  assert.equal(settleDurationMs(360), 0);
});

// ── displayMenuFit ───────────────────────────────────────────────
// A 272px popup (two bars) whose footer button sits 40px above the bottom edge.

const MARGINS = MENU_ANCHOR_GAP_PX + MENU_EDGE_MARGIN_PX;

test('displayMenuFit: a menu taller than the room above the button grows the popup to fit', () => {
  const fit = displayMenuFit({ menuHeight: 368, anchorTop: 232, viewportHeight: 272 });
  assert.equal(fit.popupMinHeight, 368 + MARGINS + 40);
  assert.equal(fit.panelMaxHeight, 232 - MARGINS);
});

test('displayMenuFit: once grown, the answer is unchanged and the whole menu fits', () => {
  const first = displayMenuFit({ menuHeight: 368, anchorTop: 232, viewportHeight: 272 });
  const grown = displayMenuFit({
    menuHeight: 368,
    anchorTop: first.popupMinHeight - 40,
    viewportHeight: first.popupMinHeight,
  });
  assert.equal(grown.popupMinHeight, first.popupMinHeight);
  assert.equal(grown.panelMaxHeight, 368);
});

test('displayMenuFit: a menu that already fits asks for no more than the popup has', () => {
  const fit = displayMenuFit({ menuHeight: 100, anchorTop: 313, viewportHeight: 353 });
  assert.ok(fit.popupMinHeight <= 353);
  assert.ok(fit.panelMaxHeight >= 100);
});

test('displayMenuFit: never asks past the browser cap; the menu scrolls in what is left', () => {
  const fit = displayMenuFit({ menuHeight: 852, anchorTop: 232, viewportHeight: 272 });
  assert.equal(fit.popupMinHeight, POPUP_MAX_HEIGHT_PX);
  const capped = displayMenuFit({ menuHeight: 852, anchorTop: POPUP_MAX_HEIGHT_PX - 40, viewportHeight: POPUP_MAX_HEIGHT_PX });
  assert.equal(capped.panelMaxHeight, POPUP_MAX_HEIGHT_PX - 40 - MARGINS);
  assert.ok(capped.panelMaxHeight < 852);
});

test('displayMenuFit: a button above the top edge leaves no room rather than a negative height', () => {
  assert.equal(displayMenuFit({ menuHeight: 200, anchorTop: 4, viewportHeight: 50 }).panelMaxHeight, 0);
});
