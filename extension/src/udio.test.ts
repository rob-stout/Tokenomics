/**
 * Unit tests for the Udio reader, against REAL captures (Free account,
 * 2026-11-23): fixtures/udio-api-usage.json and fixtures/udio-subscriptions.json.
 */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';

import { AuthError, fetchUdioUsage, learnPool, mapToSnapshot, type UdioUsage } from './udio';
import USAGE from './fixtures/udio-api-usage.json';
import SUBSCRIPTION from './fixtures/udio-subscriptions.json';

const DATA = USAGE.data as UdioUsage;
// Shortly after the capture's last_use (15:18:24Z).
const NOW = Date.UTC(2026, 10, 23, 15, 30, 0);

test('real capture: monthly is the bottom bar, from the 100-credit pool (100 left = 0%)', () => {
  const snap = mapToSnapshot(DATA, SUBSCRIPTION, NOW);
  assert.equal(snap.provider, 'udio');
  assert.equal(snap.longWindow?.label, 'Monthly');
  assert.equal(snap.longWindow?.utilization, 0); // monthly_discretionary 100 of 100 left
  assert.equal(snap.estimated, false); // Free pool size is known
  assert.equal(snap.longWindow?.resetsAt, '2026-12-23T15:17:51.795Z');
  assert.equal(snap.longWindow?.windowDurationSec, 30 * 86400);
  assert.equal(snap.longWindow?.sublabelOverride, undefined); // live countdown instead
});

test('real capture: daily is the top bar (2 of 10, resets start_day + 24h)', () => {
  const daily = mapToSnapshot(DATA, SUBSCRIPTION, NOW).shortWindow;
  assert.ok(daily);
  assert.equal(daily.label, 'Daily');
  assert.equal(daily.utilization, 20);
  assert.equal(daily.resetsAt, '2026-11-24T15:17:51.795Z');
  assert.equal(daily.windowDurationSec, 86400);
});

test('plan label comes from /api/subscriptions; falls back to tier', () => {
  assert.equal(mapToSnapshot(DATA, SUBSCRIPTION, NOW).planLabel, 'Free');
  assert.equal(mapToSnapshot(DATA, { plan: 'pro' }, NOW).planLabel, 'Pro');
  assert.equal(mapToSnapshot(DATA, null, NOW).planLabel, 'Free'); // tier: "free"
  assert.equal(mapToSnapshot({}, null, NOW).planLabel, 'Udio');
});

test('daily window already rolled → 0 used, next 24h boundary in the future', () => {
  const later = NOW + 30 * 3600 * 1000; // 30h after start_day... start was 15:17, now Nov 24 21:30
  const daily = mapToSnapshot(DATA, SUBSCRIPTION, later).shortWindow;
  assert.ok(daily);
  assert.equal(daily.utilization, 0);
  assert.equal(daily.resetsAt, '2026-11-25T15:17:51.795Z');
});

test('limits capped and zero limit safe', () => {
  const over = mapToSnapshot({ ...DATA, monthly_discretionary: -5 }, null, NOW); // overdrawn pool
  assert.equal(over.longWindow?.utilization, 100);
  const none = mapToSnapshot({ ...DATA, monthly_limit: 0, daily_throttle_limit: 0 }, null, NOW);
  assert.equal(none.longWindow?.utilization, 0);
  assert.equal(none.shortWindow.utilization, 0);
});

test('empty usage → 0%, placeholder dates in the future', () => {
  const snap = mapToSnapshot({}, null, NOW);
  assert.equal(snap.longWindow?.utilization, 0);
  assert.ok(new Date(snap.longWindow?.resetsAt).getTime() > NOW);
  assert.ok(new Date(snap.shortWindow.resetsAt ?? '').getTime() > NOW);
});

// ── fetch layer ─────────────────────────────────────────────

function stubFetch(routes: Record<string, { status: number; body?: unknown }>) {
  const calls: { url: string; credentials?: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: { credentials?: string }) => {
    calls.push({ url, credentials: init?.credentials });
    const r = routes[url] ?? { status: 404 };
    return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.body };
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const USAGE_URL = 'https://www.udio.com/api/users/current/api-usage';
const SUB_URL = 'https://www.udio.com/api/subscriptions';

test('fetch: both endpoints, same-origin cookies, real shapes', async () => {
  const stub = stubFetch({
    [USAGE_URL]: { status: 200, body: USAGE },
    [SUB_URL]: { status: 200, body: SUBSCRIPTION },
  });
  try {
    const { snapshot: snap, pool } = await fetchUdioUsage();
    assert.deepEqual(pool, { renewTime: '2026-12-23T15:17:51.795824Z', size: 100 });
    assert.equal(snap.planLabel, 'Free');
    assert.equal(snap.longWindow?.resetsAt, '2026-12-23T15:17:51.795Z');
    assert.deepEqual(stub.calls.map((c) => c.url).sort(), [SUB_URL, USAGE_URL].sort());
    assert.ok(stub.calls.every((c) => c.credentials === 'include'));
  } finally {
    stub.restore();
  }
});

test('fetch: 401 on usage → AuthError', async () => {
  const stub = stubFetch({ [USAGE_URL]: { status: 401 }, [SUB_URL]: { status: 401 } });
  try {
    await assert.rejects(fetchUdioUsage(), (e: unknown) => e instanceof AuthError);
  } finally {
    stub.restore();
  }
});

test('fetch: subscriptions failing still yields usage, plan from tier', async () => {
  const stub = stubFetch({ [USAGE_URL]: { status: 200, body: USAGE }, [SUB_URL]: { status: 500 } });
  try {
    assert.equal((await fetchUdioUsage()).snapshot.planLabel, 'Free');
  } finally {
    stub.restore();
  }
});

test('paid plans show Monthly only (no daily credits), from the API counter when no balance', () => {
  const snap = mapToSnapshot(
    { ...DATA, tier: 'pro', monthly_discretionary: undefined, monthly_used: 600, monthly_limit: 2400, daily_used: 5, daily_throttle_limit: 10 },
    { plan: 'pro' },
    NOW,
  );
  assert.equal(snap.shortWindow.label, 'Monthly');
  assert.equal(snap.shortWindow.utilization, 25);
  assert.equal(snap.longWindow, null);
  assert.equal(snap.planLabel, 'Pro');
});

test('live 2026-12-23: Free with 2 daily left; an 8-credit song came out of the monthly pool', () => {
  const snap = mapToSnapshot({ ...DATA, daily_used: 8, daily_throttle_limit: 10, monthly_discretionary: 92 }, SUBSCRIPTION, NOW);
  assert.equal(snap.shortWindow.label, 'Daily');
  assert.equal(snap.shortWindow.utilization, 80);
  assert.equal(snap.longWindow?.utilization, 8);
});

test('live 2026-11-30: a generation took 8 from the pool (100 → 92 left) = 8% used', () => {
  const snap = mapToSnapshot({ ...DATA, monthly_discretionary: 92 }, SUBSCRIPTION, NOW);
  assert.equal(snap.longWindow?.utilization, 8);
});

test('pool size: published plan sizes (Free 100, Standard 2400, Pro 6000) are exact', () => {
  assert.equal(learnPool({ ...DATA, monthly_discretionary: 92 }, null)?.size, 100);
  assert.equal(learnPool({ ...DATA, tier: 'standard', monthly_discretionary: 1800 }, null)?.size, 2400);
  const pro = learnPool({ ...DATA, tier: 'pro_monthly', monthly_discretionary: 4500 }, null);
  assert.equal(pro?.size, 6000);
  const snap = mapToSnapshot({ ...DATA, tier: 'pro_monthly', monthly_discretionary: 4500 }, { plan: 'pro' }, NOW, pro);
  assert.equal(snap.shortWindow.label, 'Monthly');
  assert.equal(snap.shortWindow.utilization, 25);
  assert.equal(snap.estimated, false);
  // Bought credits on top: more left than the plan size → the size grows to match.
  assert.equal(learnPool({ ...DATA, tier: 'standard', monthly_discretionary: 2900 }, null)?.size, 2900);
});

test('pool size: an unknown paid tier learns the most left seen this cycle, estimated', () => {
  const renew = DATA.renew_time ?? '';
  const first = learnPool({ ...DATA, tier: 'studio', monthly_discretionary: 1200 }, null);
  assert.deepEqual(first, { renewTime: renew, size: 1200 });
  const later = learnPool({ ...DATA, tier: 'studio', monthly_discretionary: 900 }, first);
  assert.equal(later?.size, 1200);
  const snap = mapToSnapshot({ ...DATA, tier: 'studio', monthly_discretionary: 900 }, { plan: 'studio' }, NOW, later);
  assert.equal(snap.shortWindow.utilization, 25);
  assert.equal(snap.estimated, true);
  // New cycle (different renew_time): starts over.
  assert.equal(learnPool({ ...DATA, tier: 'studio', monthly_discretionary: 1100, renew_time: '2027-01-23T15:17:51Z' }, first)?.size, 1100);
});
