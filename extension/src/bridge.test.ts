/**
 * Unit tests for bridge.ts — sendBridgeBatch + scheduleBridgeSend.
 *
 * Run via `npm run test`.
 *
 * Uses installMockChrome() from __mocks__/chrome.ts to control
 * sendNativeMessage responses and bridge storage. webextension-polyfill
 * delegates to globalThis.chrome at call time, so the mock covers both
 * the bridge's direct chrome.* calls and storage.ts's browser.* calls.
 */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';

import { installMockChrome, type MockChrome } from './__mocks__/chrome';
import type { BridgeResponse, BridgeSnapshot } from './bridge-types';
import { BRIDGE_SCHEMA_VERSION } from './bridge-types';

// ── Helpers ──────────────────────────────────────────────────────

function makeNativeResponse(overrides: Partial<BridgeResponse> = {}): BridgeResponse {
  return {
    ok: true,
    bridgeSchemaVersion: BRIDGE_SCHEMA_VERSION,
    macAppVersion: '2.9.0',
    ackedAt: new Date().toISOString(),
    nativeSnapshots: [],
    settings: { providerVisibility: {} },
    commands: [],
    ...overrides,
  };
}

function makeNativeSnapshot(provider: string, capturedAt: string): BridgeSnapshot {
  return {
    provider,
    capturedAt,
    shortWindow: {
      label: '5h',
      utilization: 0.5,
      resetsAt: '2026-05-14T23:00:00.000Z',
      windowDurationSec: 18000,
    },
    longWindow: null,
    planLabel: 'Pro',
  };
}

/** Wait for all microtasks and a short macro-task pause. */
function flushAsync(ms = 20): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Test state ───────────────────────────────────────────────────

// Re-imported fresh each time via dynamic import after chrome mock is installed.
// We can't use static imports for bridge because it closes over module-level
// state. Instead we import once and rely on beforeEach resetting chrome + storage.

let mock: MockChrome;

// We import bridge once at module level — each test must reset
// inFlightPromise / debounceTimer state. We do this by calling sendBridgeBatch
// fresh in each test after installing a new chrome mock. Module-level state in
// bridge.ts (inFlightPromise, debounceTimer) persists across tests but that
// only matters for the single-flight and debounce tests where we drive them
// within a single test body.
import {
  sendBridgeBatch,
  scheduleBridgeSend,
  registerRefreshWebProvidersHandler,
  sendRevokeNotice,
} from './bridge';

// ── Test 1: Wire serializer ──────────────────────────────────────

test('wire serializer: request JSON has ISO capturedAt and 0-1 utilization', async () => {
  let capturedRequest: unknown = null;

  // Install mock that captures the outbound request
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse() });
  const origSend = mock.runtime.sendNativeMessage.bind(mock.runtime);
  mock.runtime.sendNativeMessage = (_host, message, callback) => {
    capturedRequest = message;
    origSend(_host, message, callback);
  };
  (globalThis as any).chrome = mock;

  // Write a Claude snapshot into storage (utilization 0-100, capturedAt as ms)
  await new Promise<void>((resolve) => {
    chrome.storage.local.set(
      {
        claudeSnapshot: {
          provider: 'claude',
          shortWindow: {
            label: '5h',
            utilization: 42,
            resetsAt: '2026-05-14T23:00:00.000Z',
            windowDurationSec: 18000,
          },
          longWindow: null,
          extras: {},
          planLabel: 'Pro',
          capturedAt: 1_747_248_000_000, // fixed ms epoch
          estimated: false,
        },
      },
      resolve,
    );
  });

  await sendBridgeBatch('ping');

  assert.ok(capturedRequest, 'sendNativeMessage was not called');
  const req = capturedRequest as Record<string, unknown>;

  assert.equal(req['schemaVersion'], 1, 'schemaVersion should be 1');
  assert.equal(typeof req['envelopeSentAt'], 'string', 'envelopeSentAt should be a string');
  // ISO 8601 check
  assert.ok((req['envelopeSentAt'] as string).includes('T'), 'envelopeSentAt should be ISO 8601');

  const snaps = req['snapshots'] as BridgeSnapshot[];
  assert.equal(snaps.length, 1, 'should have 1 snapshot');
  const snap = snaps[0];

  // capturedAt must be ISO 8601, not a number
  assert.equal(typeof snap.capturedAt, 'string', 'capturedAt should be a string');
  assert.ok(snap.capturedAt.includes('T'), 'capturedAt should be ISO 8601');
  assert.equal(new Date(snap.capturedAt).getTime(), 1_747_248_000_000, 'capturedAt round-trips correctly');

  // utilization must be 0-1, not 0-100
  assert.ok(snap.shortWindow.utilization >= 0 && snap.shortWindow.utilization <= 1, 'utilization should be 0-1');
  assert.ok(Math.abs(snap.shortWindow.utilization - 0.42) < 0.001, 'utilization should be ~0.42');
});

// ── Regression: every web reader is transmitted (no silent drops) ──
// The bridge used to hard-code claude/midjourney/chatgpt and silently drop the
// extension-only readers (geminiConsumer/grok/perplexity/leonardo) — they were
// computed + badged but never reached the Mac. Now the gather iterates all keys.
test('gather: extension-only readers reach the Mac', async () => {
  let capturedRequest: unknown = null;
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse() });
  const origSend = mock.runtime.sendNativeMessage.bind(mock.runtime);
  mock.runtime.sendNativeMessage = (_host, message, callback) => {
    capturedRequest = message;
    origSend(_host, message, callback);
  };
  (globalThis as any).chrome = mock;

  const mkSnap = (provider: string) => ({
    provider,
    shortWindow: { label: 'w', utilization: 10, resetsAt: '2026-05-14T23:00:00.000Z', windowDurationSec: 3600 },
    longWindow: null,
    extras: {},
    planLabel: '',
    capturedAt: 1_747_248_000_000,
    estimated: false,
  });

  await new Promise<void>((resolve) => {
    chrome.storage.local.set(
      {
        geminiConsumerSnapshot: mkSnap('geminiConsumer'),
        grokSnapshot: mkSnap('grok'),
        perplexitySnapshot: mkSnap('perplexity'),
        leonardoSnapshot: mkSnap('leonardo'),
        elevenLabsSnapshot: mkSnap('elevenlabs'),
      },
      resolve,
    );
  });

  await sendBridgeBatch('snapshot');

  const req = capturedRequest as Record<string, unknown>;
  const ids = (req['snapshots'] as BridgeSnapshot[]).map((s) => s.provider);
  for (const id of ['geminiConsumer', 'grok', 'perplexity', 'leonardo', 'elevenlabs']) {
    assert.ok(ids.includes(id), `bridge must transmit ${id} (was being silently dropped)`);
  }
});

// ── Test 2: Debounce ─────────────────────────────────────────────

test('debounce: 5 scheduleBridgeSend calls within 100ms produce exactly 1 sendNativeMessage', async () => {
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse() });
  let callCount = 0;
  const origSend = mock.runtime.sendNativeMessage.bind(mock.runtime);
  mock.runtime.sendNativeMessage = (host, message, callback) => {
    callCount++;
    origSend(host, message, callback);
  };
  (globalThis as any).chrome = mock;

  scheduleBridgeSend('snapshot');
  scheduleBridgeSend('snapshot');
  scheduleBridgeSend('snapshot');
  scheduleBridgeSend('snapshot');
  scheduleBridgeSend('snapshot');

  // Wait for debounce to fire (500ms) plus a bit more
  await flushAsync(600);

  assert.equal(callCount, 1, 'Expected exactly 1 sendNativeMessage invocation');
});

// ── Test 3: Single-flight ────────────────────────────────────────

test('single-flight: calls made during a send share ONE follow-up send (C6)', async () => {
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse() });
  let callCount = 0;
  const origSend = mock.runtime.sendNativeMessage.bind(mock.runtime);
  mock.runtime.sendNativeMessage = (host, message, callback) => {
    callCount++;
    origSend(host, message, callback);
  };
  (globalThis as any).chrome = mock;

  const [r1, r2, r3] = await Promise.all([sendBridgeBatch('ping'), sendBridgeBatch('ping'), sendBridgeBatch('ping')]);

  assert.equal(callCount, 2, 'one send plus exactly one follow-up');
  assert.deepEqual(r2, r1);
  assert.equal(r2, r3, 'later callers share the same follow-up');
});

// ── Test 4: Settings merge — incoming wins ───────────────────────

test('settings merge: incoming wins when its lastChangedAt is later', async () => {
  const T0 = '2026-05-14T10:00:00.000Z';
  const T1 = '2026-05-14T11:00:00.000Z'; // T1 > T0

  mock = installMockChrome({
    nativeMessageResponse: makeNativeResponse({
      settings: {
        providerVisibility: {
          midjourney: { enabled: false, lastChangedAt: T1 },
        },
      },
    }),
  });
  (globalThis as any).chrome = mock;

  // Seed local visibility with enabled=true at T0
  await new Promise<void>((resolve) => {
    chrome.storage.local.set(
      { providerVisibility: { midjourney: { enabled: true, lastChangedAt: T0 } } },
      resolve,
    );
  });

  await sendBridgeBatch('settings');

  const stored = await new Promise<Record<string, unknown>>((resolve) => {
    chrome.storage.local.get(['providerVisibility'], resolve);
  });
  const visibility = stored['providerVisibility'] as Record<string, { enabled: boolean; lastChangedAt: string }>;
  assert.equal(visibility['midjourney']?.enabled, false, 'Incoming (later) value should win');
  assert.equal(visibility['midjourney']?.lastChangedAt, T1);
});

// ── Test 5: Settings merge — local wins ─────────────────────────

test('settings merge: local wins when its lastChangedAt is later', async () => {
  const T0 = '2026-05-14T10:00:00.000Z'; // T0 < T1
  const T1 = '2026-05-14T11:00:00.000Z';

  mock = installMockChrome({
    nativeMessageResponse: makeNativeResponse({
      settings: {
        providerVisibility: {
          midjourney: { enabled: false, lastChangedAt: T0 }, // older
        },
      },
    }),
  });
  (globalThis as any).chrome = mock;

  // Seed local with enabled=true at T1 (later)
  await new Promise<void>((resolve) => {
    chrome.storage.local.set(
      { providerVisibility: { midjourney: { enabled: true, lastChangedAt: T1 } } },
      resolve,
    );
  });

  await sendBridgeBatch('settings');

  const stored = await new Promise<Record<string, unknown>>((resolve) => {
    chrome.storage.local.get(['providerVisibility'], resolve);
  });
  const visibility = stored['providerVisibility'] as Record<string, { enabled: boolean; lastChangedAt: string }>;
  assert.equal(visibility['midjourney']?.enabled, true, 'Local (later) value should be retained');
  assert.equal(visibility['midjourney']?.lastChangedAt, T1);
});

// ── Test 6 (C4): each ok reply's nativeSnapshots replace the stored map ──

async function storedNative(): Promise<Record<string, BridgeSnapshot> | undefined> {
  const stored = await new Promise<Record<string, unknown>>((resolve) => {
    chrome.storage.local.get(['nativeSnapshots'], resolve);
  });
  return stored['nativeSnapshots'] as Record<string, BridgeSnapshot> | undefined;
}

test('C4: a native snapshot missing from an ok reply is removed', async () => {
  let currentResponse: unknown = makeNativeResponse({
    nativeSnapshots: [makeNativeSnapshot('codex', '2026-05-14T18:00:00Z'), makeNativeSnapshot('copilot', '2026-05-14T18:00:00Z')],
  });
  mock = installMockChrome({});
  mock.runtime.sendNativeMessage = (_host, _message, callback) => callback(currentResponse);
  (globalThis as any).chrome = mock;

  await sendBridgeBatch('snapshot');
  assert.deepEqual(Object.keys((await storedNative()) ?? {}).sort(), ['codex', 'copilot']);

  // Copilot disconnected on the Mac.
  currentResponse = makeNativeResponse({ nativeSnapshots: [makeNativeSnapshot('codex', '2026-05-14T18:05:00Z')] });
  await sendBridgeBatch('snapshot');
  assert.deepEqual(Object.keys((await storedNative()) ?? {}), ['codex']);

  // Mac app not running: the host sends an empty set — everything goes.
  currentResponse = makeNativeResponse({ nativeSnapshots: [], macAppRunning: false });
  await sendBridgeBatch('snapshot');
  assert.deepEqual(await storedNative(), {});
});

test('C4: a reply with no nativeSnapshots field (old host) keeps the stored map', async () => {
  const good = makeNativeSnapshot('codex', '2026-05-14T18:00:00Z');
  let currentResponse: unknown = makeNativeResponse({ nativeSnapshots: [good] });
  mock = installMockChrome({});
  mock.runtime.sendNativeMessage = (_host, _message, callback) => callback(currentResponse);
  (globalThis as any).chrome = mock;
  await sendBridgeBatch('snapshot');

  const { nativeSnapshots: _omit, ...withoutField } = makeNativeResponse();
  currentResponse = withoutField;
  await sendBridgeBatch('snapshot');
  assert.deepEqual(await storedNative(), { codex: good }, 'absent ≠ empty');

  // ok:false never touches it either.
  currentResponse = { ok: false, bridgeSchemaVersion: 1, nativeSnapshots: [], error: 'x' };
  await sendBridgeBatch('snapshot');
  assert.deepEqual(await storedNative(), { codex: good });
});

test('C4: within one reply the newer capturedAt wins for a duplicated provider', async () => {
  mock = installMockChrome({
    nativeMessageResponse: makeNativeResponse({
      nativeSnapshots: [makeNativeSnapshot('codex', '2026-05-14T18:00:00Z'), makeNativeSnapshot('codex', '2026-05-14T16:00:00Z')],
    }),
  });
  (globalThis as any).chrome = mock;
  await sendBridgeBatch('snapshot');
  assert.equal((await storedNative())?.['codex']?.capturedAt, '2026-05-14T18:00:00Z');
});

// ── C3: macAppRunning is recorded; absent means unknown ──

test('C3: macAppRunning from the reply is stored; an older host without it leaves null', async () => {
  let currentResponse: unknown = makeNativeResponse({ macAppRunning: false });
  mock = installMockChrome({});
  mock.runtime.sendNativeMessage = (_host, _message, callback) => callback(currentResponse);
  (globalThis as any).chrome = mock;
  const state = async () =>
    (await new Promise<Record<string, any>>((r) => chrome.storage.local.get(['bridgeState'], r))).bridgeState;

  await sendBridgeBatch('ping');
  assert.equal((await state()).macAppRunning, false);
  currentResponse = makeNativeResponse({ macAppRunning: true });
  await sendBridgeBatch('ping');
  assert.equal((await state()).macAppRunning, true);
  currentResponse = makeNativeResponse();
  await sendBridgeBatch('ping');
  assert.equal((await state()).macAppRunning, null);
});

// ── R1: macAppPresent is recorded; absent means the host didn't say ──

test('R1: macAppPresent from the reply is stored; an older host without it leaves null', async () => {
  let currentResponse: unknown = makeNativeResponse({ macAppRunning: false, macAppPresent: false });
  mock = installMockChrome({});
  mock.runtime.sendNativeMessage = (_host, _message, callback) => callback(currentResponse);
  (globalThis as any).chrome = mock;
  const state = async () =>
    (await new Promise<Record<string, any>>((r) => chrome.storage.local.get(['bridgeState'], r))).bridgeState;

  await sendBridgeBatch('ping');
  assert.equal((await state()).macAppPresent, false);
  currentResponse = makeNativeResponse({ macAppRunning: true, macAppPresent: true });
  await sendBridgeBatch('ping');
  assert.equal((await state()).macAppPresent, true);
  currentResponse = makeNativeResponse({ macAppRunning: false });
  await sendBridgeBatch('ping');
  assert.equal((await state()).macAppPresent, null);
});

// ── Test 7: Error path ───────────────────────────────────────────

test('error path: lastError causes sendBridgeBatch to resolve null and append bridgeStatus error', async () => {
  mock = installMockChrome({ nativeMessageError: 'Specified native messaging host not found.' });
  (globalThis as any).chrome = mock;

  const result = await sendBridgeBatch('ping');

  assert.equal(result, null, 'Should resolve to null on error');

  const stored = await new Promise<Record<string, unknown>>((resolve) => {
    chrome.storage.local.get(['bridgeState'], resolve);
  });
  const state = stored['bridgeState'] as { status: Array<{ level: string }> };
  assert.ok(Array.isArray(state?.status), 'bridgeState.status should be an array');
  const lastEntry = state.status[state.status.length - 1];
  assert.equal(lastEntry?.level, 'error', 'Last status entry should be level=error');
});

// ── Test 8: Unknown command silently ignored ─────────────────────

test('unknown command: does not throw; appends a warn-level status entry', async () => {
  mock = installMockChrome({
    nativeMessageResponse: makeNativeResponse({
      commands: [{ kind: 'alienOverlord' }],
    }),
  });
  (globalThis as any).chrome = mock;

  // Register a no-op handler so refreshWebProviders is wired
  registerRefreshWebProvidersHandler(() => undefined);

  let threw = false;
  try {
    await sendBridgeBatch('ping');
  } catch {
    threw = true;
  }

  assert.equal(threw, false, 'Should not throw on unknown command');

  const stored = await new Promise<Record<string, unknown>>((resolve) => {
    chrome.storage.local.get(['bridgeState'], resolve);
  });
  const state = stored['bridgeState'] as { status: Array<{ level: string; message: string }> };
  const warnEntry = state.status.find((e) => e.level === 'warn');
  assert.ok(warnEntry, 'Should have a warn-level status entry for unknown command');
  assert.ok(warnEntry.message.includes('alienOverlord'), 'Warn message should mention the unknown command kind');
});

// ── Test 9: Schema version cached ───────────────────────────────

test('schema version cached: bridgeState.lastBridgeSchemaVersion reflects response', async () => {
  mock = installMockChrome({
    nativeMessageResponse: makeNativeResponse({ bridgeSchemaVersion: 1 }),
  });
  (globalThis as any).chrome = mock;

  await sendBridgeBatch('ping');

  const stored = await new Promise<Record<string, unknown>>((resolve) => {
    chrome.storage.local.get(['bridgeState'], resolve);
  });
  const state = stored['bridgeState'] as { lastBridgeSchemaVersion: number };
  assert.equal(state.lastBridgeSchemaVersion, 1, 'Schema version should be cached after successful handshake');
});

// ── A bad reset date must not poison the whole message ──────

import { toBridgeSnapshotSafe } from './bridge';

test('toBridgeSnapshotSafe: empty short-window reset → snapshot left out (any provider but the Gemini app)', () => {
  const snap = {
    provider: 'suno' as const,
    shortWindow: { label: 'Monthly', utilization: 10, resetsAt: '', windowDurationSec: 18000 },
    longWindow: null,
    extras: {},
    planLabel: 'Pro',
    capturedAt: Date.UTC(2026, 10, 23),
  };
  assert.equal(toBridgeSnapshotSafe(snap), null);
});

test('toBridgeSnapshotSafe: the Gemini app\u2019s idle 5-hour window goes to the Mac as its own idle window; weekly kept', () => {
  const weekly = { label: 'Weekly', utilization: 2, resetsAt: '2026-11-27T00:00:00.000Z', windowDurationSec: 604800 };
  const snap = {
    provider: 'geminiConsumer' as const,
    shortWindow: { label: '5-Hour Window', utilization: 0, resetsAt: '', windowDurationSec: 18000 },
    longWindow: weekly,
    extras: {},
    planLabel: 'Gemini',
    capturedAt: Date.UTC(2026, 10, 23),
  };
  const wire = toBridgeSnapshotSafe(snap);
  // Swift's Date.distantFuture: the Mac's "no reset" (no countdown, no pace
  // dot, never "reset passed"), shown with the override, as for idle Claude.
  assert.deepEqual(wire?.shortWindow, {
    label: '5-Hour Window',
    utilization: 0,
    resetsAt: '4001-01-01T00:00:00Z',
    windowDurationSec: 18000,
    sublabelOverride: 'No active session',
  });
  assert.equal(
    (Date.parse('4001-01-01T00:00:00Z') - Date.parse('2001-01-01T00:00:00Z')) / 1000,
    63113904000,
    'exactly Date.distantFuture (seconds since the 2001 reference date)',
  );
  assert.equal(wire?.longWindow?.resetsAt, '2026-11-27T00:00:00Z');
  // A running window is sent as it is.
  const running = toBridgeSnapshotSafe({ ...snap, shortWindow: { ...snap.shortWindow, utilization: 5, resetsAt: '2026-11-23T05:00:00.000Z' } });
  assert.deepEqual(running?.shortWindow, { label: '5-Hour Window', utilization: 0.05, resetsAt: '2026-11-23T05:00:00Z', windowDurationSec: 18000 });
});

test('toBridgeSnapshotSafe: empty long-window reset → long window dropped, rest kept', () => {
  const snap = {
    provider: 'geminiConsumer' as const,
    shortWindow: { label: '5-Hour', utilization: 10, resetsAt: '2026-11-23T20:00:00.000Z', windowDurationSec: 18000 },
    longWindow: { label: 'Weekly', utilization: 5, resetsAt: '', windowDurationSec: 604800 },
    extras: {},
    planLabel: 'Pro',
    capturedAt: Date.UTC(2026, 10, 23),
  };
  const wire = toBridgeSnapshotSafe(snap);
  assert.ok(wire);
  assert.equal(wire.longWindow, null);
  assert.equal(wire.shortWindow.utilization, 0.1);
});

// ── Provider order sync ──────────────────────────────────────────

async function readStoredOrder(): Promise<{ order: string[]; lastChangedAt: string } | undefined> {
  const stored = await new Promise<Record<string, unknown>>((resolve) => {
    chrome.storage.local.get(['providerOrder'], resolve);
  });
  return stored['providerOrder'] as { order: string[]; lastChangedAt: string } | undefined;
}

test('order sync: newer Mac order is adopted and keeps the Mac timestamp', async () => {
  mock = installMockChrome({
    nativeMessageResponse: makeNativeResponse({
      settings: { providerVisibility: {}, providerOrder: { order: ['udio', 'claude'], lastChangedAt: '2026-11-23T11:00:00Z' } },
    }),
  });
  (globalThis as any).chrome = mock;
  await new Promise<void>((r) => chrome.storage.local.set(
    { providerOrder: { order: ['claude', 'udio'], lastChangedAt: '2026-11-23T10:00:00Z' } }, r));

  await sendBridgeBatch('settings');

  const order = await readStoredOrder();
  assert.equal(order?.lastChangedAt, '2026-11-23T11:00:00Z');
  assert.ok(order!.order.indexOf('udio') < order!.order.indexOf('claude'));
});

test('order sync: our newer order wins and is sent to the Mac', async () => {
  let sent: any = null;
  mock = installMockChrome({
    nativeMessageResponse: makeNativeResponse({
      settings: { providerVisibility: {}, providerOrder: { order: ['udio', 'claude'], lastChangedAt: '2026-11-23T10:00:00Z' } },
    }),
  });
  const realSend = mock.runtime.sendNativeMessage;
  mock.runtime.sendNativeMessage = (host, msg, cb) => { sent = msg; realSend(host, msg, cb); };
  (globalThis as any).chrome = mock;
  const local = { order: ['claude', 'udio'], lastChangedAt: '2026-11-23T12:00:00Z' };
  await new Promise<void>((r) => chrome.storage.local.set({ providerOrder: local }, r));

  await sendBridgeBatch('settings');

  assert.deepEqual(await readStoredOrder(), local);
  assert.deepEqual(sent.settings.providerOrder, local);
});

test('order sync: no stored order sends none; an old Mac with no order field changes nothing', async () => {
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse() });
  (globalThis as any).chrome = mock;
  await sendBridgeBatch('settings');
  assert.equal(await readStoredOrder(), undefined);
});

test('toBridgeSnapshotSafe: a null/empty/invalid reset can never be serialized', () => {
  const base = {
    provider: 'claude' as const,
    shortWindow: { label: 'x', utilization: 10, resetsAt: '2026-11-23T20:00:00.000Z', windowDurationSec: 18000 },
    longWindow: null,
    extras: {},
    planLabel: 'Pro',
    capturedAt: Date.UTC(2026, 10, 23),
  };
  for (const bad of [null, undefined, '', 'not a date']) {
    const asBad = (v: unknown) => v as unknown as string;
    const shortBad = { ...base, shortWindow: { ...base.shortWindow, resetsAt: asBad(bad) } };
    assert.equal(toBridgeSnapshotSafe(shortBad), null, `short ${String(bad)}`);
    const longBad = { ...base, longWindow: { ...base.shortWindow, resetsAt: asBad(bad) } };
    const wire = toBridgeSnapshotSafe(longBad);
    assert.ok(wire);
    assert.equal(wire.longWindow, null, `long ${String(bad)}`);
    assert.ok(!JSON.stringify(wire).includes('"resetsAt":null'));
  }
});

test('toBridgeSnapshotSafe: perplexity paid placeholder reset passes through (whole seconds)', () => {
  const capturedAt = Date.UTC(2026, 10, 23);
  const reset = new Date(capturedAt + 7 * 86_400_000).toISOString().replace('.000Z', 'Z');
  const snap = {
    provider: 'perplexity' as const,
    shortWindow: { label: 'Pro Searches', utilization: 40, resetsAt: reset, windowDurationSec: 0, sublabelOverride: '300 left · resets weekly' },
    longWindow: null,
    extras: {},
    planLabel: 'Pro',
    capturedAt,
    estimated: true,
  };
  const wire = toBridgeSnapshotSafe(snap);
  assert.ok(wire);
  assert.equal(wire.shortWindow.resetsAt, reset);
  assert.equal(wire.estimated, true);
});

test('extra bars and usage credits ride along on the wire (Perplexity Pro)', () => {
  const later = new Date(Date.now() + 7 * 86400_000).toISOString();
  const wire = toBridgeSnapshotSafe({
    provider: 'perplexity',
    shortWindow: { label: 'Weekly usage', utilization: 100, resetsAt: later, windowDurationSec: 604800 },
    longWindow: { label: 'Pro Searches', utilization: 0, resetsAt: later, windowDurationSec: 0, sublabelOverride: '200 left · resets weekly' },
    extras: {
      scopedWeekly: [{ label: 'Deep Research', utilization: 0, resetsAt: later, windowDurationSec: 0, sublabelOverride: '20 left · recovers monthly' }],
      usageCredits: { used: 2.15, limit: 40, currency: 'USD' },
    },
    planLabel: 'Pro',
    capturedAt: Date.now(),
    estimated: false,
  });
  assert.equal(wire?.extraWindows?.[0]?.label, 'Deep Research');
  assert.equal(wire?.extraWindows?.[0]?.utilization, 0);
  assert.deepEqual(wire?.credits, { used: 2.15, limit: 40, currency: 'USD' });
});

// ── A refresh command is acted on once, however often it comes back ──

test('refreshWebProviders: each issue runs once; undated (old Mac) at most every 10 min', async () => {
  let runs = 0;
  mock = installMockChrome({
    nativeMessageResponse: makeNativeResponse({
      commands: [{ kind: 'refreshWebProviders', issuedAt: '2026-11-30T22:00:00Z' }],
    }),
  });
  (globalThis as any).chrome = mock;
  registerRefreshWebProvidersHandler(() => { runs += 1; });
  await sendBridgeBatch('ping');
  await sendBridgeBatch('ping');
  await sendBridgeBatch('ping');
  assert.equal(runs, 1, 'the same issued command must not loop');

  mock = installMockChrome({
    nativeMessageResponse: makeNativeResponse({ commands: [{ kind: 'refreshWebProviders' }] }),
  });
  (globalThis as any).chrome = mock;
  runs = 0;
  registerRefreshWebProvidersHandler(() => { runs += 1; });
  await sendBridgeBatch('ping');
  await sendBridgeBatch('ping');
  assert.equal(runs, 1, 'an undated command from an older Mac app is rate-limited');
});

// ── C1 / CD2-1 / C5: every date on the wire is whole-second UTC ──

import { FRACTIONAL_SECONDS } from './wire-date';

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => collectStrings(v, out));
  return out;
}

async function captureRequest(seed: Record<string, unknown>): Promise<Record<string, any>> {
  let sent: unknown = null;
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse() });
  const realSend = mock.runtime.sendNativeMessage;
  mock.runtime.sendNativeMessage = (host, msg, cb) => { sent = msg; realSend(host, msg, cb); };
  (globalThis as any).chrome = mock;
  await new Promise<void>((r) => chrome.storage.local.set({ consent: { version: 99 }, ...seed }, r));
  await sendBridgeBatch('snapshot');
  assert.ok(sent, 'sendNativeMessage was not called');
  return sent as Record<string, any>;
}

const WIRE_DATE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;

test('C1: no string sent to the bridge has fractional seconds', async () => {
  const req = await captureRequest({
    claudeSnapshot: {
      provider: 'claude',
      shortWindow: { label: '5h', utilization: 42, resetsAt: '2026-11-26T03:19:59.582303+00:00', windowDurationSec: 18000 },
      longWindow: { label: '7d', utilization: 10, resetsAt: '2026-12-07T19:11:48.858000Z', windowDurationSec: 604800 },
      extras: { scopedWeekly: [{ label: 'Fable', utilization: 5, resetsAt: '2026-12-07T19:11:48.1Z', windowDurationSec: 604800 }] },
      planLabel: 'Pro',
      capturedAt: 1_747_248_000_123,
    },
    providerVisibility: { grok: { enabled: false, lastChangedAt: '2026-12-04T10:00:05.900Z' } },
    providerOrder: { order: ['claude', 'grok'], lastChangedAt: '2026-12-04T10:00:05.123Z' },
  });
  const strings = collectStrings(req);
  for (const s of strings) assert.ok(!FRACTIONAL_SECONDS.test(s), `fractional seconds on the wire: ${s}`);
  assert.match(req.envelopeSentAt, WIRE_DATE);
  const snap = req.snapshots[0];
  for (const d of [snap.capturedAt, snap.shortWindow.resetsAt, snap.longWindow.resetsAt, snap.extraWindows[0].resetsAt]) {
    assert.match(d, WIRE_DATE);
  }
  assert.equal(snap.shortWindow.resetsAt, '2026-11-26T03:19:59Z');
  assert.equal(req.settings.providerVisibility.grok.lastChangedAt, '2026-12-04T10:00:05Z');
  assert.equal(req.settings.providerOrder.lastChangedAt, '2026-12-04T10:00:05Z');
});

const baseSnap = {
  provider: 'perplexity' as const,
  shortWindow: { label: 'x', utilization: 10, resetsAt: '2026-12-07T06:00:00Z', windowDurationSec: 86400 },
  longWindow: null,
  extras: {},
  planLabel: 'Pro',
  capturedAt: Date.UTC(2026, 11, 4),
};

test('CD2-1: date-only / zone-less / RFC 1123 resetsAt is normalized to a full UTC timestamp', () => {
  for (const reset of ['2026-12-07', '2026-12-07T06:00:00', 'Mon, 07 Dec 2026 06:00:00 GMT', '2026-12-07T06:00:00.1234567890Z']) {
    const wire = toBridgeSnapshotSafe({ ...baseSnap, shortWindow: { ...baseSnap.shortWindow, resetsAt: reset } });
    assert.ok(wire, reset);
    assert.match(wire.shortWindow.resetsAt, WIRE_DATE, reset);
  }
});

test('CD2-1: NaN / Infinity utilization drops that window, not the batch', () => {
  const longBad = toBridgeSnapshotSafe({ ...baseSnap, longWindow: { ...baseSnap.shortWindow, utilization: NaN } });
  assert.ok(longBad);
  assert.equal(longBad.longWindow, null);
  assert.equal(toBridgeSnapshotSafe({ ...baseSnap, shortWindow: { ...baseSnap.shortWindow, utilization: Infinity } }), null);
  assert.equal(toBridgeSnapshotSafe({ ...baseSnap, shortWindow: { ...baseSnap.shortWindow, windowDurationSec: NaN } }), null);
  const extraBad = toBridgeSnapshotSafe({
    ...baseSnap,
    extras: { scopedWeekly: [{ ...baseSnap.shortWindow, utilization: NaN }], usageCredits: { used: NaN, limit: 1, currency: 'USD' } },
  });
  assert.ok(extraBad);
  assert.equal(extraBad.extraWindows, undefined);
  assert.equal(extraBad.credits, undefined);
});

test('CD2-1: one bad snapshot does not stop the others being sent', async () => {
  const good = { ...baseSnap, provider: 'grok' };
  const bad = { ...baseSnap, provider: 'udio', shortWindow: { ...baseSnap.shortWindow, utilization: NaN } };
  const req = await captureRequest({ grokSnapshot: good, udioSnapshot: bad });
  assert.deepEqual(req.snapshots.map((s: BridgeSnapshot) => s.provider), ['grok']);
});

test('C5: same-second stamps — the local value wins the tie', async () => {
  mock = installMockChrome({
    nativeMessageResponse: makeNativeResponse({
      settings: { providerVisibility: { grok: { enabled: true, lastChangedAt: '2026-12-04T10:00:05Z' } } },
    }),
  });
  (globalThis as any).chrome = mock;
  await new Promise<void>((r) => chrome.storage.local.set({
    consent: { version: 99 },
    providerVisibility: { grok: { enabled: false, lastChangedAt: '2026-12-04T10:00:05.900Z' } },
  }, r));
  await sendBridgeBatch('settings');
  const stored = await new Promise<Record<string, any>>((r) => chrome.storage.local.get(['providerVisibility'], r));
  assert.equal(stored.providerVisibility.grok.enabled, false);
});

// ── C2: a host `ok:false` is a failure, not a sync ──

test('C2: ok:false leaves lastSuccessAt unchanged, records the error, and stores nothing from the reply', async () => {
  let runs = 0;
  mock = installMockChrome({
    nativeMessageResponse: {
      ok: false,
      bridgeSchemaVersion: 1,
      macAppVersion: '2.10.5',
      ackedAt: '2026-12-04T10:00:00Z',
      nativeSnapshots: [makeNativeSnapshot('codex', '2026-12-04T10:00:00Z')],
      settings: { providerVisibility: { grok: { enabled: false, lastChangedAt: '2030-01-01T00:00:00Z' } } },
      commands: [{ kind: 'refreshWebProviders', issuedAt: '2026-12-04T10:00:00Z' }],
      error: 'decode failed: x',
    },
  });
  (globalThis as any).chrome = mock;
  registerRefreshWebProvidersHandler(() => { runs += 1; });
  await new Promise<void>((r) => chrome.storage.local.set({
    consent: { version: 99 },
    bridgeState: { lastSuccessAt: 1234, lastBridgeSchemaVersion: 1, lastMacAppVersion: '2.10.5', status: [] },
  }, r));

  const result = await sendBridgeBatch('ping');

  assert.equal(result, null);
  const stored = await new Promise<Record<string, any>>((r) =>
    chrome.storage.local.get(['bridgeState', 'nativeSnapshots', 'providerVisibility'], r));
  assert.equal(stored.bridgeState.lastSuccessAt, 1234, 'lastSuccessAt must not move');
  const last = stored.bridgeState.status.at(-1);
  assert.equal(last.level, 'error');
  assert.ok(last.message.includes('decode failed: x'));
  assert.equal(stored.bridgeState.lastHostError.message, 'decode failed: x');
  assert.equal(stored.nativeSnapshots, undefined, 'no native snapshots merged');
  assert.equal(stored.providerVisibility, undefined, 'no settings merged');
  assert.equal(runs, 0, 'no commands dispatched');
});

test('C2: a later ok:true clears the host error', async () => {
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse() });
  (globalThis as any).chrome = mock;
  await new Promise<void>((r) => chrome.storage.local.set({
    consent: { version: 99 },
    bridgeState: { lastSuccessAt: null, lastBridgeSchemaVersion: 1, lastMacAppVersion: null, status: [], lastHostError: { at: 1, message: 'x' } },
  }, r));
  await sendBridgeBatch('ping');
  const stored = await new Promise<Record<string, any>>((r) => chrome.storage.local.get(['bridgeState'], r));
  assert.equal(stored.bridgeState.lastHostError, null);
  assert.ok(stored.bridgeState.lastSuccessAt > 0);
});

// ── CD2-4: never claim a newer schema than the Mac speaks ──

test('CD2-4: request schemaVersion never exceeds the version the Mac last reported', async () => {
  let sent: any = null;
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse() });
  const realSend = mock.runtime.sendNativeMessage;
  mock.runtime.sendNativeMessage = (host, msg, cb) => { sent = msg; realSend(host, msg, cb); };
  (globalThis as any).chrome = mock;
  await new Promise<void>((r) => chrome.storage.local.set({
    consent: { version: 99 },
    bridgeState: { lastSuccessAt: null, lastBridgeSchemaVersion: 0, lastMacAppVersion: null, status: [] },
  }, r));
  await sendBridgeBatch('ping');
  assert.equal(sent.schemaVersion, BRIDGE_SCHEMA_VERSION, 'nonsense (<1) reports are ignored');

  await new Promise<void>((r) => chrome.storage.local.set({
    bridgeState: { lastSuccessAt: null, lastBridgeSchemaVersion: 7, lastMacAppVersion: null, status: [] },
  }, r));
  await sendBridgeBatch('ping');
  assert.equal(sent.schemaVersion, BRIDGE_SCHEMA_VERSION, 'a newer Mac gets our own version');
});

test('CD2-4: an ok:false reply still records the schema the host speaks', async () => {
  mock = installMockChrome({
    nativeMessageResponse: { ok: false, bridgeSchemaVersion: 1, error: 'unsupported schemaVersion 2' },
  });
  (globalThis as any).chrome = mock;
  await new Promise<void>((r) => chrome.storage.local.set({ consent: { version: 99 } }, r));
  await sendBridgeBatch('ping');
  const stored = await new Promise<Record<string, any>>((r) => chrome.storage.local.get(['bridgeState'], r));
  assert.equal(stored.bridgeState.lastBridgeSchemaVersion, 1);
});

// ── C6: a reading written during a send goes out right after it ──

test('C6: a send requested while one is in flight triggers one follow-up carrying the new snapshot', async () => {
  const requests: any[] = [];
  let release: (() => void) | null = null;
  mock = installMockChrome({});
  mock.runtime.sendNativeMessage = (_host, msg, cb) => {
    requests.push(msg);
    if (requests.length === 1) release = () => cb(makeNativeResponse());
    else cb(makeNativeResponse());
  };
  (globalThis as any).chrome = mock;
  await new Promise<void>((r) => chrome.storage.local.set({ consent: { version: 99 } }, r));

  const first = sendBridgeBatch('heartbeat');
  await flushAsync(10);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].snapshots.length, 0);

  await new Promise<void>((r) => chrome.storage.local.set({ grokSnapshot: { ...baseSnap, provider: 'grok' } }, r));
  const second = sendBridgeBatch('snapshot');
  release!();
  await Promise.all([first, second]);

  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].snapshots.map((s: BridgeSnapshot) => s.provider), ['grok']);
});

// ── M3-3: a toggle saved during a send survives the reply ──

test('M3-3: visibility saved during an in-flight send survives the reply', async () => {
  mock = installMockChrome({});
  mock.runtime.sendNativeMessage = (_host, _msg, cb) => {
    // The options page saves a toggle while the Mac is answering.
    chrome.storage.local.set(
      { providerVisibility: { midjourney: { enabled: false, lastChangedAt: '2026-12-04T10:00:00Z' }, suno: { enabled: false, lastChangedAt: '2026-12-04T10:00:01Z' } } },
      () => cb(makeNativeResponse({ settings: { providerVisibility: { claude: { enabled: true, lastChangedAt: '2026-12-04T09:00:00Z' } } } })),
    );
  };
  (globalThis as any).chrome = mock;
  await new Promise<void>((r) => chrome.storage.local.set({
    consent: { version: 99 },
    providerVisibility: { midjourney: { enabled: false, lastChangedAt: '2026-12-04T10:00:00Z' } },
  }, r));

  await sendBridgeBatch('settings');

  const stored = await new Promise<Record<string, any>>((r) => chrome.storage.local.get(['providerVisibility'], r));
  assert.equal(stored.providerVisibility.suno?.enabled, false, 'the in-flight toggle must survive');
  assert.equal(stored.providerVisibility.midjourney.enabled, false);
  assert.equal(stored.providerVisibility.claude.enabled, true, "the Mac's entry is merged in");
});

// ── D8 / CD2-2: nothing is sent or stored without consent ──

async function allStored(): Promise<Record<string, unknown>> {
  return new Promise((r) => chrome.storage.local.get(null, r));
}

test('D8: without consent the heartbeat sends no data and stores nothing from the reply', async () => {
  let sent: any = null;
  mock = installMockChrome({
    consent: false,
    nativeMessageResponse: makeNativeResponse({
      nativeSnapshots: [makeNativeSnapshot('codex', '2026-12-04T10:00:00Z')],
      settings: { providerVisibility: { grok: { enabled: false, lastChangedAt: '2026-12-04T10:00:00Z' } }, providerOrder: { order: ['udio'], lastChangedAt: '2026-12-04T10:00:00Z' } },
      commands: [{ kind: 'refreshWebProviders', issuedAt: '2026-12-04T10:00:00Z' }],
    }),
  });
  const realSend = mock.runtime.sendNativeMessage;
  mock.runtime.sendNativeMessage = (host, msg, cb) => { sent = msg; realSend(host, msg, cb); };
  (globalThis as any).chrome = mock;
  let runs = 0;
  registerRefreshWebProvidersHandler(() => { runs += 1; });
  // A snapshot left behind must not be sent either.
  await new Promise<void>((r) => chrome.storage.local.set({ grokSnapshot: { ...baseSnap, provider: 'grok' } }, r));

  await sendBridgeBatch('heartbeat');

  assert.ok(sent, 'the consent-less ping still tells the Mac the extension exists');
  assert.deepEqual(sent.snapshots, []);
  assert.equal(sent.settings, undefined);
  assert.equal(sent.clearWebSnapshots, undefined, 'only a revoke asks the Mac to forget');
  assert.deepEqual(Object.keys(await allStored()), ['grokSnapshot'], 'nothing from the reply is stored');
  assert.equal(runs, 0);
});

test('CD2-2: the revoke notice asks the Mac to forget, at top level, while consent and data still exist', async () => {
  let sent: any = null;
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse({ nativeSnapshots: [makeNativeSnapshot('codex', '2026-12-04T10:00:00Z')] }) });
  const realSend = mock.runtime.sendNativeMessage;
  mock.runtime.sendNativeMessage = (host, msg, cb) => { sent = msg; realSend(host, msg, cb); };
  (globalThis as any).chrome = mock;
  await new Promise<void>((r) => chrome.storage.local.set({ grokSnapshot: { ...baseSnap, provider: 'grok' } }, r));
  const before = await allStored();

  await sendRevokeNotice();

  assert.equal(sent.clearWebSnapshots, true, 'top-level field');
  assert.equal(sent.requestedActions, undefined);
  assert.deepEqual(sent.snapshots, [], 'no readings sent with the revoke');
  assert.equal(sent.settings, undefined);
  assert.deepEqual(await allStored(), before, 'nothing stored from the reply');
});

test('D8: consent withdrawn while the Mac is answering → the reply is not stored', async () => {
  mock = installMockChrome({});
  mock.runtime.sendNativeMessage = (_host, _msg, cb) => {
    // "Stop reading and delete my data" lands mid-exchange.
    (chrome.storage.local as any).set({ consent: undefined }, () =>
      cb(makeNativeResponse({ nativeSnapshots: [makeNativeSnapshot('codex', '2026-12-04T10:00:00Z')] })));
  };
  (globalThis as any).chrome = mock;

  await sendBridgeBatch('heartbeat');

  const stored = await allStored();
  assert.equal(stored['nativeSnapshots'], undefined);
  assert.equal(stored['bridgeState'], undefined);
});

// ── R4: "Stop reading and delete my data" vs a send already under way ──

test('R4: the revoke notice waits for an in-flight send, whose reply is then not stored', async () => {
  const sent: any[] = [];
  let releaseFirst: (() => void) | null = null;
  mock = installMockChrome({});
  mock.runtime.sendNativeMessage = (_host, msg, cb) => {
    sent.push(msg);
    const reply = () => cb(makeNativeResponse({ nativeSnapshots: [makeNativeSnapshot('codex', '2026-12-04T10:00:00Z')] }));
    if (sent.length === 1) releaseFirst = reply; // the heartbeat's host is slow
    else reply();
  };
  (globalThis as any).chrome = mock;
  await new Promise<void>((r) => chrome.storage.local.set({ grokSnapshot: { ...baseSnap, provider: 'grok' } }, r));

  const heartbeat = sendBridgeBatch('heartbeat');
  await flushAsync();
  assert.equal(sent.length, 1, 'the heartbeat is in flight');

  const revoke = sendRevokeNotice();
  await flushAsync();
  try {
    assert.equal(sent.length, 1, 'the revoke must not overtake the in-flight send');
  } finally {
    // Never leave the bridge's single-flight stuck for the tests after this one.
    (releaseFirst as (() => void) | null)?.();
  }
  await Promise.all([heartbeat, revoke]);

  assert.equal(sent.length, 2);
  assert.equal(sent[0].snapshots.length, 1, 'the in-flight send carried readings');
  assert.equal(sent[1].clearWebSnapshots, true, 'the revoke reached the Mac last');
  const stored = await allStored();
  assert.equal(stored['nativeSnapshots'], undefined, 'the in-flight reply is not stored');
  assert.equal(stored['bridgeState'], undefined);
});

test('R4: a pending debounced send is dropped by the revoke', async () => {
  const sent: any[] = [];
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse() });
  const realSend = mock.runtime.sendNativeMessage;
  mock.runtime.sendNativeMessage = (host, msg, cb) => { sent.push(msg); realSend(host, msg, cb); };
  (globalThis as any).chrome = mock;

  scheduleBridgeSend('snapshot');
  await sendRevokeNotice();
  await flushAsync(600);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].clearWebSnapshots, true);
});

test('R4: after the revoke, sends carry no readings and store nothing until consent is granted again', async () => {
  const sent: any[] = [];
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse({ nativeSnapshots: [makeNativeSnapshot('codex', '2026-12-04T10:00:00Z')] }) });
  const realSend = mock.runtime.sendNativeMessage;
  mock.runtime.sendNativeMessage = (host, msg, cb) => { sent.push(msg); realSend(host, msg, cb); };
  (globalThis as any).chrome = mock;
  await new Promise<void>((r) => chrome.storage.local.set({ grokSnapshot: { ...baseSnap, provider: 'grok' } }, r));

  await sendRevokeNotice();
  // The heartbeat alarm fires before the popup's storage clear lands.
  await sendBridgeBatch('heartbeat');
  assert.deepEqual(sent[1].snapshots, [], 'no readings after the revoke');
  assert.equal((await allStored())['nativeSnapshots'], undefined);

  await new Promise<void>((r) => mock.storage.local.clear(r));
  await sendBridgeBatch('heartbeat'); // sees consent gone
  await new Promise<void>((r) =>
    chrome.storage.local.set({ consent: { version: Number.MAX_SAFE_INTEGER, grantedAt: Date.now() }, grokSnapshot: { ...baseSnap, provider: 'grok' } }, r));
  await sendBridgeBatch('heartbeat');
  assert.equal(sent[3].snapshots.length, 1, 'a new grant syncs again');
  assert.ok((await allStored())['nativeSnapshots'], 'and stores the reply');
});

test('R4: a storage clear between the reply writes stops every later write', async () => {
  mock = installMockChrome({ nativeMessageResponse: makeNativeResponse({ nativeSnapshots: [makeNativeSnapshot('codex', '2026-12-04T10:00:00Z')] }) });
  const realSet = mock.storage.local.set;
  mock.storage.local.set = (items, cb) => {
    realSet(items, cb);
    // "Stop reading and delete my data" clears storage right after the first reply write.
    if ('nativeSnapshots' in items) mock.storage.local.clear();
  };
  (globalThis as any).chrome = mock;

  await sendBridgeBatch('heartbeat');

  assert.deepEqual(await allStored(), {}, 'nothing written back after the clear');
});
