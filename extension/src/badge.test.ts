import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { pickBadgeValue } from './badge';
import { effectiveUtilization, hasWindowReset, type ProviderUsageSnapshot } from './snapshot';
import type { ProviderId } from './types';

const NOW = Date.UTC(2026, 11, 4, 12);

function snap(provider: ProviderId, utilization: number, resetsInMs = 3600_000): ProviderUsageSnapshot {
  return {
    provider,
    shortWindow: { label: 'w', utilization, resetsAt: new Date(NOW + resetsInMs).toISOString(), windowDurationSec: 18000 },
    longWindow: null,
    extras: {},
    planLabel: 'Pro',
    capturedAt: NOW - 60_000,
  };
}

const none = new Set<ProviderId>();

test('badge: smart mode shows the highest visible, signed-in reading', () => {
  const value = pickBadgeValue({
    pinned: null,
    snapshots: { claude: snap('claude', 40), grok: snap('grok', 70) },
    visibility: {},
    signedOut: none,
    now: NOW,
  });
  assert.equal(value, 70);
});

test('D5: a hidden provider is left out of the badge', () => {
  const value = pickBadgeValue({
    pinned: null,
    snapshots: { claude: snap('claude', 40), midjourney: snap('midjourney', 95) },
    visibility: { midjourney: { enabled: false, lastChangedAt: '2026-12-04T10:00:00Z' } },
    signedOut: none,
    now: NOW,
  });
  assert.equal(value, 40);
});

test('D1: a signed-out provider is left out of the badge', () => {
  const snapshots = { claude: snap('claude', 87), grok: snap('grok', 10) };
  assert.equal(pickBadgeValue({ pinned: null, snapshots, visibility: {}, signedOut: new Set(['claude']), now: NOW }), 10);
  assert.equal(pickBadgeValue({ pinned: 'claude', snapshots, visibility: {}, signedOut: new Set(['claude']), now: NOW }), null);
});

test('D2: a window that reset since its reading counts as 0%', () => {
  const value = pickBadgeValue({
    pinned: null,
    // Read at NOW - 60s, reset at NOW - 30s: the reset came after the reading.
    snapshots: { geminiConsumer: snap('geminiConsumer', 100, -30_000), claude: snap('claude', 12) },
    visibility: {},
    signedOut: none,
    now: NOW,
  });
  assert.equal(value, 12);
});

test('badge: nothing to show → null (badge cleared)', () => {
  assert.equal(pickBadgeValue({ pinned: null, snapshots: {}, visibility: {}, signedOut: none, now: NOW }), null);
});

test('D2: utilization reads as 0 after resetsAt; unknown reset keeps the value', () => {
  const w = { label: 'w', utilization: 80, resetsAt: new Date(NOW).toISOString(), windowDurationSec: 18000 };
  const before = NOW - 60_000;
  assert.equal(hasWindowReset(w, before, NOW), true);
  assert.equal(effectiveUtilization(w, before, NOW), 0);
  assert.equal(effectiveUtilization(w, before, NOW - 1), 80);
  assert.equal(effectiveUtilization({ ...w, resetsAt: '' }, before, NOW), 80);
  // Unknown reading time counts as taken before the reset, as on the Mac.
  assert.equal(effectiveUtilization(w, undefined, NOW), 0);
});

test('R3: a reading taken after its own reset time is kept (matches the Mac)', () => {
  // Copilot: reset date "2026-12-01" = 00:00 UTC, GitHub still reports 80% at 15:00.
  const resetsAt = Date.parse('2026-12-01T00:00:00Z');
  const capturedAt = Date.parse('2026-12-01T14:59:00Z');
  const now = Date.parse('2026-12-01T15:00:00Z');
  const w = { label: 'Premium', utilization: 80, resetsAt: new Date(resetsAt).toISOString(), windowDurationSec: 2_592_000 };
  assert.equal(hasWindowReset(w, capturedAt, now), false);
  assert.equal(effectiveUtilization(w, capturedAt, now), 80);
  // Reading exactly at the reset is the new window's number too (Mac: readAt >= resetsAt).
  assert.equal(hasWindowReset(w, resetsAt, now), false);
  // Taken before the reset: emptied.
  assert.equal(hasWindowReset(w, resetsAt - 1, now), true);
});


test('R3: the badge keeps a reading taken after its reset time', () => {
  const late = { ...snap('copilot', 80, -3 * 3600_000), capturedAt: NOW - 60_000 };
  assert.equal(pickBadgeValue({ pinned: null, snapshots: { copilot: late }, visibility: {}, signedOut: none, now: NOW }), 80);
  const early = { ...late, capturedAt: NOW - 4 * 3600_000 };
  assert.equal(pickBadgeValue({ pinned: null, snapshots: { copilot: early }, visibility: {}, signedOut: none, now: NOW }), 0);
});
