/**
 * Regression tests for the Gemini consumer usage parser.
 *
 * Fixtures are real batchexecute envelopes captured via chrome-devtools-mcp.
 * The jSf9Qc inner payload is:
 *   [schemaVer, [ [remaining, utilFraction, periodType, [[resetSec, nanos]]], … ], flag]
 *   - index0 = remaining compute units (counts down with use)
 *   - index1 = utilization as a 0–1 fraction (used / cap)  → utilization% = index1 * 100
 *   periodType 1 = 5-Hour, 2 = Weekly.
 *
 * The before/after pair below proves the index meaning: a task that consumed
 * 227 units moved index0 600→373 (5h) and index1 0→0.38 (= 227/600), confirming
 * index1 is the fraction — NOT index0/index1 = cap/used.
 */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';

import { extractRpc, mapToSnapshot } from './gemini';

// ── Fixtures (real captures) ──────────────────────────────────────

// BEFORE the task — Free-tier account, 0% on both windows.
const FIXTURE_ZERO = `)]}'

189
[["wrb.fr","jSf9Qc","[1,[[600,0,1,[[1780373288,362509000]]],[12096,0,2,[[1780960088,362513000]]]],false]",null,null,null,"generic"],["di",193],["af.httprm",192,"-7132290681884234964",20]]
25
[["e",4,null,null,225]]`;

// AFTER the task — same account, after burning 227 compute units.
// 5h: remaining 373, fraction 0.38 (→ 38%); weekly: remaining 11869, fraction 0.01873998 (→ 2%).
const FIXTURE_USED = `)]}'

200
[["wrb.fr","jSf9Qc","[1,[[373,0.38,1,[[1780432870,316087000]]],[11869,0.01873998,2,[[1781019670,316166000]]]],false]",null,null,null,"generic"],["di",30],["af.httprm",29,"-1",20]]
25
[["e",4,null,null,200]]`;

const NOW = 1_748_800_000_000; // fixed timestamp, well before the resets

// ── extractRpc ────────────────────────────────────────────────────

test('extractRpc: decodes the inner payload for the real fixture', () => {
  const inner = extractRpc(FIXTURE_ZERO, 'jSf9Qc');
  assert.ok(Array.isArray(inner), 'expected array');
});

test('extractRpc: returns undefined when there is no entry for the rpcid', () => {
  assert.equal(extractRpc(FIXTURE_ZERO, 'unknownRpc'), undefined);
});

test('extractRpc: returns undefined for an empty string', () => {
  assert.equal(extractRpc('', 'jSf9Qc'), undefined);
});

test('extractRpc: returns null when the inner payload is not valid JSON', () => {
  const broken = '[["wrb.fr","jSf9Qc","NOT_VALID_JSON",null,null,null,"generic"]]';
  assert.equal(extractRpc(broken, 'jSf9Qc'), null);
});

// ── Gold path: real before/after captures ────────────────────────

test('ZERO capture: both windows at 0%', () => {
  const snap = mapToSnapshot(extractRpc(FIXTURE_ZERO, 'jSf9Qc'), NOW);
  assert.equal(snap.provider, 'geminiConsumer');
  assert.equal(snap.estimated, false);
  assert.equal(snap.planLabel, 'Gemini');
  assert.equal(snap.shortWindow.utilization, 0);
  assert.equal(snap.longWindow!.utilization, 0);
});

test('USED capture: 5h = 38%, weekly = 2% (index1 is the fraction, not used count)', () => {
  const snap = mapToSnapshot(extractRpc(FIXTURE_USED, 'jSf9Qc'), NOW);
  assert.equal(snap.shortWindow.utilization, 38); // round(0.38 * 100)
  assert.equal(snap.longWindow!.utilization, 2);  // round(0.01873998 * 100)
});

test('window routing + durations: 5h → shortWindow, weekly → longWindow', () => {
  const snap = mapToSnapshot(extractRpc(FIXTURE_ZERO, 'jSf9Qc'), NOW);
  assert.equal(snap.shortWindow.label, '5-Hour Window');
  assert.equal(snap.shortWindow.windowDurationSec, 5 * 3600);
  assert.equal(snap.longWindow!.label, 'Weekly');
  assert.equal(snap.longWindow!.windowDurationSec, 7 * 86400);
});

test('reset timestamps decode from epoch seconds to ISO 8601', () => {
  const snap = mapToSnapshot(extractRpc(FIXTURE_ZERO, 'jSf9Qc'), NOW);
  assert.equal(new Date(snap.shortWindow.resetsAt).getTime(), 1780373288 * 1000);
  assert.equal(new Date(snap.longWindow!.resetsAt).getTime(), 1780960088 * 1000);
});

test('capturedAt is the passed-in now', () => {
  const snap = mapToSnapshot(extractRpc(FIXTURE_ZERO, 'jSf9Qc'), NOW);
  assert.equal(snap.capturedAt, NOW);
});

// ── utilization math (index1 = 0–1 fraction) ─────────────────────

test('fraction 0.5 → 50%', () => {
  // [remaining, utilFraction, periodType, reset]
  const inner = [1, [[300, 0.5, 1, [[1780373288, 0]]]], false];
  assert.equal(mapToSnapshot(inner, NOW).shortWindow.utilization, 50);
});

test('fraction 1.0 → 100%', () => {
  const inner = [1, [[0, 1, 1, [[1780373288, 0]]]], false];
  assert.equal(mapToSnapshot(inner, NOW).shortWindow.utilization, 100);
});

test('fraction > 1 clamps to 100', () => {
  const inner = [1, [[0, 1.5, 1, [[1780373288, 0]]]], false];
  assert.equal(mapToSnapshot(inner, NOW).shortWindow.utilization, 100);
});

test('negative fraction clamps to 0', () => {
  const inner = [1, [[600, -0.1, 1, [[1780373288, 0]]]], false];
  assert.equal(mapToSnapshot(inner, NOW).shortWindow.utilization, 0);
});

test('5h and weekly carry independent fractions', () => {
  const inner = [1, [[480, 0.2, 1, [[1780373288, 0]]], [6048, 0.5, 2, [[1780960088, 0]]]], false];
  const snap = mapToSnapshot(inner, NOW);
  assert.equal(snap.shortWindow.utilization, 20);
  assert.equal(snap.longWindow!.utilization, 50);
});

// ── defensiveness ─────────────────────────────────────────────────

test('null inner → safe defaults, no throw', () => {
  const snap = mapToSnapshot(null, NOW);
  assert.equal(snap.provider, 'geminiConsumer');
  assert.equal(snap.shortWindow.utilization, 0);
  assert.equal(snap.longWindow, null);
  assert.equal(snap.estimated, false);
});

test('empty array inner → safe defaults', () => {
  const snap = mapToSnapshot([], NOW);
  assert.equal(snap.shortWindow.utilization, 0);
  assert.equal(snap.longWindow, null);
});

test('missing reset → resetsAt is empty string', () => {
  const inner = [1, [[600, 0, 1, []]], false];
  assert.equal(mapToSnapshot(inner, NOW).shortWindow.resetsAt, '');
});

test('string values coerce safely to 0 (schema drift)', () => {
  const inner = [1, [[373 as unknown, '0.38' as unknown as number, 1 as unknown, [[1780432870, 0]]]], false];
  // a string fraction coerces to 0 rather than NaN
  assert.equal(mapToSnapshot(inner, NOW).shortWindow.utilization, 0);
});

test('an unknown periodType alone is not shown: the 5-hour bar is idle', () => {
  const inner = [1, [[480, 0.5, 99, [[1780373288, 0]]]], false];
  const snap = mapToSnapshot(inner, NOW);
  assert.deepEqual(snap.shortWindow, { label: '5-Hour Window', utilization: 0, resetsAt: '', windowDurationSec: 5 * 3600 });
  assert.equal(snap.longWindow, null);
});

// ── Window types beyond 1 and 2 (type 6 seen live, Dec 2026) ─────────────────

/** A 7-element window entry: [remaining, fraction, type, [[resetSec, nanos]] | null, null, null, cap]. */
const entry = (type: number, used: number, cap: number, resetSec: number | null) =>
  [cap - used, 0, type, resetSec === null ? null : [[resetSec, 0]], null, null, cap];
const SOON = Math.floor(NOW / 1000) + 3 * 3600;
const WEEK = Math.floor(NOW / 1000) + 6 * 86400;
const IDLE = { label: '5-Hour Window', utilization: 0, resetsAt: '', windowDurationSec: 5 * 3600 };

test('types [6,2] (the 5-hour window idle, Google omits type 1): idle 5-hour bar, no reset, no pace; weekly intact', async () => {
  const { computePace } = await import('./snapshot');
  const snap = mapToSnapshot([1, [entry(6, 0, 600, null), entry(2, 300, 12096, WEEK)], false], NOW);
  assert.deepEqual(snap.shortWindow, IDLE);
  assert.equal(computePace(snap.shortWindow, NOW), 0);
  assert.deepEqual(snap.longWindow, {
    label: 'Weekly',
    utilization: 2,
    resetsAt: new Date(WEEK * 1000).toISOString(),
    windowDurationSec: 7 * 86400,
  });
});

test('types [6,2,1] (running): the 5-hour bar is type 1\u2019s, whatever the order', () => {
  for (const order of [[6, 2, 1], [1, 6, 2], [2, 1, 6]]) {
    const byType: Record<number, unknown[]> = { 1: entry(1, 12, 600, SOON), 6: entry(6, 300, 600, null), 2: entry(2, 300, 12096, WEEK) };
    const snap = mapToSnapshot([1, order.map((t) => byType[t]), false], NOW);
    assert.deepEqual(
      snap.shortWindow,
      { label: '5-Hour Window', utilization: 2, resetsAt: new Date(SOON * 1000).toISOString(), windowDurationSec: 5 * 3600 },
      String(order),
    );
    assert.equal(snap.longWindow?.label, 'Weekly', String(order));
  }
});

test('type 6 with a non-zero value and no type 1: still the idle bar, never type 6\u2019s number', () => {
  const snap = mapToSnapshot([1, [entry(6, 450, 600, SOON), entry(2, 0, 12096, WEEK)], false], NOW);
  assert.deepEqual(snap.shortWindow, IDLE);
});

test('types [1] only: the 5-hour bar, no weekly', () => {
  const snap = mapToSnapshot([1, [entry(1, 60, 600, SOON)], false], NOW);
  assert.equal(snap.shortWindow.utilization, 10);
  assert.equal(snap.longWindow, null);
});

test('types [6] only: idle 5-hour bar, nothing else', () => {
  const snap = mapToSnapshot([1, [entry(6, 60, 600, null)], false], NOW);
  assert.deepEqual(snap.shortWindow, IDLE);
  assert.equal(snap.longWindow, null);
});

test('no type 2: an unknown entry resetting about a week out is the weekly bar; one that doesn\u2019t is not shown', () => {
  const weekish = mapToSnapshot([1, [entry(1, 0, 600, SOON), entry(9, 60, 600, WEEK)], false], NOW);
  assert.deepEqual([weekish.longWindow?.label, weekish.longWindow?.utilization], ['Weekly', 10]);
  const daily = mapToSnapshot([1, [entry(1, 0, 600, SOON), entry(9, 60, 600, Math.floor(NOW / 1000) + 20 * 3600)], false], NOW);
  assert.equal(daily.longWindow, null);
  const withWeekly = mapToSnapshot([1, [entry(9, 60, 600, WEEK), entry(2, 0, 12096, WEEK)], false], NOW);
  assert.equal(withWeekly.longWindow?.utilization, 0, 'type 2 wins over a week-long unknown');
});

test('the stored snapshot carries no extra entries (nothing new for the Mac)', () => {
  const snap = mapToSnapshot([1, [entry(6, 300, 600, null), entry(2, 0, 12096, WEEK), entry(1, 12, 600, SOON)], false], NOW);
  assert.deepEqual(Object.keys(snap).sort(), ['capturedAt', 'estimated', 'extras', 'longWindow', 'planLabel', 'provider', 'shortWindow']);
  assert.deepEqual(snap.extras, {});
});

test('no label is ever "Window N", and every mapped snapshot passes the plausibility check', async () => {
  const { isPlausibleGeminiSnapshot } = await import('./gemini');
  for (const types of [[1, 2], [6, 2], [6, 2, 1], [6], [9], [9, 2], [3, 4, 5], [1]]) {
    const snap = mapToSnapshot([1, types.map((t) => entry(t, 30, 600, t === 6 ? null : t === 2 ? WEEK : SOON)), false], NOW);
    for (const w of [snap.shortWindow, snap.longWindow]) if (w) assert.doesNotMatch(w.label, /Window \d|Current usage/, String(types));
    assert.equal(snap.shortWindow.label, '5-Hour Window', String(types));
    assert.equal(isPlausibleGeminiSnapshot(snap, NOW), true, String(types));
  }
});

test('the self-test shape line: types, reset present, entry lengths; no usage numbers', async () => {
  const { describeWindowShape, parseWindows } = await import('./gemini');
  const line = describeWindowShape(parseWindows([1, [entry(6, 77, 600, null), entry(2, 88, 12096, WEEK)], false]));
  assert.equal(line, 'types [6,2], reset [no,yes], lengths [7,7]');
  assert.doesNotMatch(line, /77|88|600|12096/);
});

// ── 7-element windows: index6 = cap (live capture 2026-11-25, weekly first) ──

test('capped payload (weekly first): routes by period type, 0% used', () => {
  const inner = [1, [
    [12096, 0, 2, [[1796255094, 930488000]], null, null, 12096],
    [600, 0, 1, [[1795668294, 930485000]], null, null, 600],
  ], false];
  const snap = mapToSnapshot(inner, NOW);
  assert.equal(snap.shortWindow.label, '5-Hour Window');
  assert.equal(snap.shortWindow.utilization, 0);
  assert.equal(snap.longWindow?.label, 'Weekly');
  assert.equal(snap.longWindow?.utilization, 0);
  assert.equal(snap.longWindow?.resetsAt, new Date(1796255094 * 1000).toISOString());
});

test('cap present: utilization = (cap - remaining) / cap', () => {
  const inner = [1, [[373, 0.38, 1, [[1780432870, 0]], null, null, 600]], false];
  assert.equal(mapToSnapshot(inner, NOW).shortWindow.utilization, 38);
});

test('cap present but fraction missing: still computed from the cap', () => {
  const inner = [1, [[9000, null, 2, [[1780432870, 0]], null, null, 12096]], false];
  assert.equal(mapToSnapshot(inner, NOW).longWindow?.utilization, 26);
});

test('cap absent: falls back to the index1 fraction', () => {
  const inner = [1, [[373, 0.38, 1, [[1780432870, 0]]]], false];
  assert.equal(mapToSnapshot(inner, NOW).shortWindow.utilization, 38);
});

test('remaining above cap clamps to 0%', () => {
  const inner = [1, [[700, 0, 1, [[1780432870, 0]], null, null, 600]], false];
  assert.equal(mapToSnapshot(inner, NOW).shortWindow.utilization, 0);
});

test('plausible snapshot: utilizations 0–100, resets within a day back and eight days ahead, the right provider', async () => {
  const { isPlausibleGeminiSnapshot } = await import('./gemini');
  const now = Date.parse('2026-12-21T12:00:00Z');
  const win = (resetsAt: string, utilization = 5) => ({ label: '5-Hour Window', utilization, resetsAt, windowDurationSec: 18000 });
  const snap = (shortWindow: unknown, longWindow: unknown = null) => ({ provider: 'geminiConsumer', shortWindow, longWindow, extras: {}, capturedAt: now });
  assert.equal(isPlausibleGeminiSnapshot(snap(win('2026-12-21T15:00:00Z')), now), true);
  assert.equal(isPlausibleGeminiSnapshot(snap(win('')), now), true, 'no reset known');
  assert.equal(isPlausibleGeminiSnapshot(snap(win('2026-12-21T15:00:00Z'), win('2026-12-28T00:00:00Z')), now), true);
  assert.equal(isPlausibleGeminiSnapshot(snap(win('2030-01-01T00:00:00Z')), now), false, 'years ahead');
  assert.equal(isPlausibleGeminiSnapshot(snap(win('2026-12-19T00:00:00Z')), now), false, 'days ago');
  assert.equal(isPlausibleGeminiSnapshot(snap(win('soon')), now), false);
  assert.equal(isPlausibleGeminiSnapshot(snap(win('', 140)), now), false);
  assert.equal(isPlausibleGeminiSnapshot(snap(win('', Number.NaN)), now), false);
  assert.equal(isPlausibleGeminiSnapshot({ ...snap(win('')), provider: 'claude' }, now), false);
  assert.equal(isPlausibleGeminiSnapshot(null, now), false);
});


test('self-test facts about unknown types: status words only, changed/same/first in memory, no values', async () => {
  const { describeUnknownWindows, unknownWindowFacts } = await import('./gemini');
  const seen = new Map<number, string>();
  const payload = (used6: number) => [1, [entry(6, used6, 600, null), entry(2, 0, 12096, WEEK), entry(1, 12, 600, SOON)], false];
  const first = describeUnknownWindows(unknownWindowFacts(payload(0)), seen);
  assert.equal(first, 'type 6: util zero, remaining nonzero, cap=short, first');
  assert.equal(describeUnknownWindows(unknownWindowFacts(payload(0)), seen), 'type 6: util zero, remaining nonzero, cap=short, same');
  const changed = describeUnknownWindows(unknownWindowFacts(payload(37)), seen);
  assert.equal(changed, 'type 6: util zero, remaining nonzero, cap=short, changed');
  for (const line of [first, changed]) assert.doesNotMatch(line, /37|563|600|12096|\d{3,}/);
  const noCap = describeUnknownWindows(unknownWindowFacts([1, [[0, 0, 6, null]], false]), new Map());
  assert.equal(noCap, 'type 6: util zero, remaining zero, cap=none, first');
  assert.equal(describeUnknownWindows(unknownWindowFacts([1, [entry(1, 0, 600, SOON)], false]), new Map()), '', 'only types that aren\u2019t shown');
});
