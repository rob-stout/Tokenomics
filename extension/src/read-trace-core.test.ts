import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  boundTraces,
  emptyTraces,
  firstFailureIndex,
  formatTraceLine,
  MAX_TRACE_BYTES,
  MAX_TRACE_STEPS,
  mergeTrace,
  sanitizeStep,
  sanitizeStoredTraces,
  sanitizeTrace,
  setTraceSink,
  startTrace,
  TRACE_REFRESH_MS,
  isGateResult,
  lastSeen,
  touchTrace,
  traceOutcomeKind,
  traceRecords,
  traceShape,
  type ReadTrace,
  type TraceStepName,
} from './read-trace-core';

/** A clock that advances `step` ms per call. */
function clock(start = 1_700_000_000_000, step = 10): () => number {
  let t = start;
  return () => {
    const now = t;
    t += step;
    return now;
  };
}

function trace(overrides: Partial<ReadTrace> = {}): ReadTrace {
  return {
    provider: 'claude',
    trigger: 'alarm',
    at: 1_700_000_040_000,
    ms: 300,
    outcome: 'ok',
    ok: true,
    steps: [{ step: 'consent', result: 'ok' }, { step: 'usage', result: 'ok', ms: 120 }],
    ...overrides,
    ...(overrides.ok === false && !overrides.outcome ? { outcome: 'failed' as const } : {}),
  };
}

// ── Recorder ───────────────────────────────────────────────

test('recorder: steps in order, ends once, hands the trace to the sink', () => {
  const seen: ReadTrace[] = [];
  setTraceSink((t) => seen.push(t));
  try {
    const t = startTrace('claude', 'alarm', { now: clock(1_700_000_059_990, 100) });
    t.step('consent', 'ok').step('tab', 'ok', 2).step('usage', 'http-403', undefined, 88).step('parse', 'skipped');
    const ended = t.end();
    assert.ok(ended);
    assert.equal(t.end(), null, 'a second end is a no-op');
    t.step('store', 'ok');
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0], {
      provider: 'claude',
      trigger: 'alarm',
      at: 1_700_000_040_000, // the end time (…060_090) rounded down to the minute
      ms: 100,
      outcome: 'failed',
      ok: false,
      steps: [
        { step: 'consent', result: 'ok' },
        { step: 'tab', result: 'ok', detail: 2 },
        { step: 'usage', result: 'http-403', ms: 88 },
        { step: 'parse', result: 'skipped' },
      ],
    });
  } finally {
    setTraceSink(null);
  }
});

test('recorder: ok comes from the steps unless the read says otherwise', () => {
  const a = startTrace('perplexity', 'alarm');
  a.step('quota', 'http-403').step('store', 'ok');
  a.outcome(true);
  assert.equal(a.end()?.ok, true, 'a tolerated 403 on an optional endpoint');
  const b = startTrace('chatgpt', 'alarm');
  b.step('consent', 'ok').step('parse', 'skipped');
  b.outcome(false);
  assert.equal(b.end()?.ok, false);
  const c = startTrace('grok', 'refresh');
  c.step('consent', 'ok').step('backoff', 'skipped');
  assert.equal(c.end()?.ok, true, 'skipped is not a failure');
});

test('recorder: caps steps at MAX_TRACE_STEPS and marks the trace truncated', () => {
  const t = startTrace('perplexity', 'alarm');
  for (let i = 0; i < MAX_TRACE_STEPS + 5; i += 1) t.step('request', 'ok');
  const ended = t.end();
  assert.equal(ended?.steps.length, MAX_TRACE_STEPS);
  assert.equal(ended?.truncated, true);
});

test('recorder: a sink that throws never breaks the read; discard sends nothing', () => {
  let calls = 0;
  setTraceSink(() => {
    calls += 1;
    throw new Error('sink broke');
  });
  try {
    assert.doesNotThrow(() => startTrace('udio', 'alarm').end());
    const d = startTrace('udio', 'alarm');
    d.discard();
    assert.equal(d.end(), null);
    assert.equal(calls, 1);
  } finally {
    setTraceSink(null);
  }
});

test('recorder: a cast-in hostile value is dropped at runtime', () => {
  const t = startTrace('claude', 'alarm');
  t.step('https://claude.ai/api/organizations/0f3c8a1e-1234-4abc-9def-0123456789ab/usage' as TraceStepName, 'ok');
  t.step('usage', 'Error: Unexpected token < in JSON at position 0' as never);
  t.step('usage', 'ok', 'person@example.com' as never);
  t.step('consent', 'ok');
  assert.deepEqual(t.end()?.steps, [{ step: 'usage', result: 'ok' }, { step: 'consent', result: 'ok' }]);
});

// ── Sanitiser ──────────────────────────────────────────────

test('sanitiser: keeps only listed names, results, labels and bounded numbers', () => {
  assert.deepEqual(sanitizeStep({ step: 'usage', result: 'http-403', detail: 2, ms: 87.6 }), {
    step: 'usage',
    result: 'http-403',
    detail: 2,
    ms: 88,
  });
  assert.deepEqual(sanitizeStep({ step: 'sync', result: 'ok', detail: 'scheduled' }), { step: 'sync', result: 'ok', detail: 'scheduled' });
});

test('sanitiser: hostile input never survives', () => {
  const hostile: unknown[] = [
    null,
    undefined,
    'usage ok',
    42,
    [],
    { step: 'organizations?org=acme', result: 'ok' },
    { step: 'usage', result: 'http-99' },
    { step: 'usage', result: 'http-4031' },
    { step: 'usage', result: 'http-999' },
    { step: 'usage', result: 'HTTP-403' },
    { step: 'usage', result: 'ok; drop table' },
    { step: '__proto__', result: 'ok' },
    { step: 'constructor', result: 'ok' },
    { step: { toString: () => 'usage' }, result: 'ok' },
  ];
  for (const raw of hostile) assert.equal(sanitizeStep(raw), null, JSON.stringify(raw) ?? String(raw));

  const leakyDetails: unknown[] = [
    'sk_live_1234567890abcdef',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
    'person@example.com',
    'Max 20x',
    'Acme Corp',
    'https://claude.ai/api/organizations',
    '0f3c8a1e-1234-4abc-9def-0123456789ab',
    'Cookie: sessionKey=abc',
    'TypeError: Failed to fetch',
    '403',
    { label: 'usage' },
    ['scheduled'],
    -1,
    NaN,
    Infinity,
    -Infinity,
  ];
  for (const detail of leakyDetails) {
    const clean = sanitizeStep({ step: 'usage', result: 'ok', detail, ms: detail });
    assert.deepEqual(clean, { step: 'usage', result: 'ok' }, `detail ${String(detail)} was dropped`);
  }

  // Huge numbers are capped, not passed through (no smuggling data as digits).
  assert.equal(sanitizeStep({ step: 'tab', result: 'ok', detail: 9_007_199_254_740_991 })?.detail, 86_400_000);
  // Extra fields are not copied.
  assert.deepEqual(sanitizeStep({ step: 'tab', result: 'ok', url: 'https://x', body: '{"email":"a@b"}' }), { step: 'tab', result: 'ok' });
});

test('sanitiser: whole traces need a known subject, trigger and outcome', () => {
  assert.equal(sanitizeTrace({ ...trace(), provider: 'evil.example' }), null);
  assert.equal(sanitizeTrace({ ...trace(), trigger: 'because I said so' }), null);
  assert.equal(sanitizeTrace({ ...trace(), ok: 'yes' }), null);
  assert.equal(sanitizeTrace({ ...trace(), at: 'yesterday' }), null);
  assert.equal(sanitizeTrace({ ...trace(), steps: 'consent ok' }), null);
  const cleaned = sanitizeTrace({ ...trace(), at: 1_700_000_059_999, extra: 'x', steps: [{ step: 'x', result: 'ok' }, { step: 'consent', result: 'ok' }] });
  assert.deepEqual(cleaned, { ...trace(), steps: [{ step: 'consent', result: 'ok' }] });
  assert.equal(sanitizeTrace({ ...trace(), provider: 'mac-sync' })?.provider, 'mac-sync');
});

test('sanitiser: stored traces keep only entries filed under their own subject', () => {
  const raw = {
    last: {
      claude: trace(),
      grok: trace(), // filed under the wrong subject
      ['__proto__']: trace({ provider: 'udio' }),
      udio: { provider: 'udio', trigger: 'alarm', at: 0, ms: 0, ok: true, steps: [{ step: 'consent', result: 'ok', detail: 'person@example.com' }] },
    },
    failed: 'nope',
  };
  const out = sanitizeStoredTraces(JSON.parse(JSON.stringify(raw)));
  assert.deepEqual(Object.keys(out.last).sort(), ['claude', 'udio']);
  assert.deepEqual(out.last.udio?.steps, [{ step: 'consent', result: 'ok' }]);
  assert.deepEqual(out.failed, {});
  assert.deepEqual(sanitizeStoredTraces(undefined), emptyTraces());
});

// ── Log line ───────────────────────────────────────────────

test('formatter: one compact line naming the first failure', () => {
  const failed = trace({
    ok: false,
    ms: 412,
    steps: [
      { step: 'consent', result: 'ok' },
      { step: 'access', result: 'ok' },
      { step: 'tab', result: 'ok', detail: 2 },
      { step: 'usage', result: 'http-403', ms: 88 },
      { step: 'parse', result: 'skipped' },
      { step: 'store', result: 'skipped' },
    ],
  });
  assert.equal(
    formatTraceLine(failed),
    'trace claude (alarm, failed): 1 consent ok · 2 access ok · 3 tab ok (2) · 4 usage http-403 (88 ms) ← first failure · 5 parse skipped · 6 store skipped (412 ms)',
  );
  assert.equal(firstFailureIndex(failed), 3);
});

test('formatter: an ok trace marks nothing, even with a tolerated failure', () => {
  const ok = trace({ provider: 'perplexity', steps: [{ step: 'quota', result: 'http-403' }, { step: 'sync', result: 'ok', detail: 'scheduled' }] });
  ok.steps[0] = { step: 'quota', result: 'http-403', tolerated: true };
  assert.equal(formatTraceLine(ok), 'trace perplexity (alarm, ok): 1 quota http-403 (tolerated) · 2 sync ok (scheduled) (300 ms)');
  assert.equal(firstFailureIndex(ok), null);
  assert.equal(formatTraceLine(trace({ steps: [], truncated: true })), 'trace claude (alarm, ok): … (300 ms)');
});

// ── Keeping the last traces ────────────────────────────────

test('merge: a repeat of the same shape is not written again until the refresh time passes', () => {
  const first = mergeTrace(emptyTraces(), trace());
  assert.ok(first);
  assert.equal(mergeTrace(first, trace({ at: trace().at + 60_000, ms: 999 })), null, 'only timings changed');
  const later = mergeTrace(first, trace({ at: trace().at + TRACE_REFRESH_MS }));
  assert.equal(later?.last.claude?.at, trace().at + TRACE_REFRESH_MS);
  const otherTrigger = mergeTrace(first, trace({ trigger: 'refresh' }));
  assert.equal(otherTrigger?.last.claude?.trigger, 'refresh');
});

test('merge: the last failure survives the next success, and is not stored twice', () => {
  const failure = trace({ ok: false, steps: [{ step: 'usage', result: 'http-500' }] });
  let stored = mergeTrace(emptyTraces(), failure);
  assert.ok(stored);
  assert.equal(stored.last.claude, failure);
  assert.equal(stored.failed.claude, undefined, 'the last trace already is the failure');

  stored = mergeTrace(stored, trace({ at: failure.at + 60_000 }));
  assert.ok(stored);
  assert.equal(stored.last.claude?.ok, true);
  assert.equal(stored.failed.claude, failure, 'kept after a success');

  const success2 = mergeTrace(stored, trace({ at: failure.at + TRACE_REFRESH_MS + 60_000 }));
  assert.equal(success2?.failed.claude, failure, 'still kept after more successes');

  const failure2 = trace({ ok: false, at: failure.at + 120_000, steps: [{ step: 'tab', result: 'no-tab' }] });
  const after = mergeTrace(stored, failure2);
  assert.equal(after?.last.claude, failure2);
  assert.equal(after?.failed.claude, undefined);
  // Other providers are untouched.
  const withGrok = mergeTrace(stored, trace({ provider: 'grok' }));
  assert.equal(withGrok?.failed.claude, failure);
});

test('bound: stays under the byte cap, dropping old failures first, then the oldest last traces', () => {
  const big = (provider: ReadTrace['provider'], at: number, ok: boolean): ReadTrace =>
    trace({ provider, at, ok, steps: Array.from({ length: MAX_TRACE_STEPS }, () => ({ step: 'request' as const, result: 'http-503' as const, ms: 12_345 })) });
  const stored = {
    last: { claude: big('claude', 3, true), grok: big('grok', 1, true), udio: big('udio', 2, true) },
    attempt: {},
    failed: { claude: big('claude', 0, false), udio: big('udio', 5, false) },
  };
  const size = JSON.stringify(stored).length;
  const bounded = boundTraces(stored, size - 1);
  assert.deepEqual(Object.keys(bounded.failed), ['udio'], 'the oldest failure went first');
  const tight = boundTraces(stored, Math.floor(size / 3));
  assert.deepEqual(tight.failed, {});
  assert.ok(JSON.stringify(tight).length <= Math.floor(size / 3));
  assert.equal(tight.last.grok, undefined, 'then the oldest last trace');
  // Every subject at the step cap still fits the default bound with room to spare.
  const all = { last: {} as Record<string, ReadTrace>, attempt: {} as Record<string, ReadTrace>, failed: {} as Record<string, ReadTrace> };
  for (const p of ['claude', 'chatgpt', 'midjourney', 'grok', 'perplexity', 'udio', 'leonardo', 'elevenlabs', 'geminiConsumer', 'suno', 'mac-sync'] as const) {
    all.last[p] = big(p, 1, true);
  }
  assert.ok(JSON.stringify(boundTraces(all)).length <= MAX_TRACE_BYTES);
});

// ── Gates, tolerated failures, outcomes ────────────────────

test('outcomes: a gate is not attempted, a tolerated failure is not a failure, a real one fails', () => {
  const gate = startTrace('claude', 'alarm');
  gate.step('consent', 'ok').step('tab', 'no-tab');
  assert.equal(gate.end()?.outcome, 'not-attempted');
  const tolerated = startTrace('perplexity', 'alarm');
  tolerated.step('quota', 'http-403', undefined, 90, true).step('store', 'ok');
  const t = tolerated.end();
  assert.equal(t?.outcome, 'ok');
  assert.equal(t && firstFailureIndex(t), null);
  const real = startTrace('claude', 'alarm');
  real.step('quota', 'http-403', undefined, undefined, true).step('usage', 'http-500').step('credentials', 'no-credentials');
  const r = real.end();
  assert.equal(r?.outcome, 'failed');
  assert.equal(r && firstFailureIndex(r), 1, 'the tolerated step is never the first failure');
  for (const result of ['no-consent', 'backoff', 'no-tab', 'tab-not-ready', 'no-access', 'no-credentials']) assert.equal(isGateResult(result), true, result);
  for (const result of ['http-429', 'signed-out', 'key-store-error', 'timeout', 'ok', 'skipped']) assert.equal(isGateResult(result), false, result);
  assert.equal(traceOutcomeKind({ outcome: 'not-attempted' }), 'not-attempted');
  // `tolerated` survives storage only on a failure kind.
  assert.deepEqual(sanitizeStep({ step: 'usage', result: 'ok', tolerated: true }), { step: 'usage', result: 'ok' });
  assert.deepEqual(sanitizeStep({ step: 'quota', result: 'http-403', tolerated: 'yes' }), { step: 'quota', result: 'http-403' });
});

const gateTrace = (at: number, result: 'backoff' | 'no-tab') =>
  trace({ at, outcome: 'not-attempted', ok: false, steps: [{ step: 'consent', result: 'ok' }, { step: result === 'backoff' ? 'backoff' : 'tab', result }] });

test('scenario A: a 429 and then backoff skips — the 429 stays the last attempt and the failure', () => {
  const t429 = trace({ at: 0, outcome: 'failed', ok: false, steps: [{ step: 'usage', result: 'http-429' }] });
  let stored = mergeTrace(emptyTraces(), t429);
  assert.ok(stored);
  for (const at of [5, 10, 15].map((m) => m * 60_000)) {
    stored = mergeTrace(stored, gateTrace(at, 'backoff')) ?? stored;
  }
  assert.equal(stored.last.claude?.outcome, 'not-attempted');
  assert.equal(stored.attempt.claude, t429, 'the last real read is still known');
  assert.equal(stored.failed.claude, undefined, 'kept once, as the attempt');
  const records = traceRecords(stored).claude;
  assert.equal(records?.failed, t429);
  assert.equal(records?.attempt, t429);
});

test('scenario B: a 403 and then the tab closes — "no tab" never replaces the 403', () => {
  const t403 = trace({ at: 0, outcome: 'failed', ok: false, steps: [{ step: 'usage', result: 'http-403' }] });
  let stored = mergeTrace(emptyTraces(), t403);
  assert.ok(stored);
  stored = mergeTrace(stored, gateTrace(5 * 60_000, 'no-tab')) ?? stored;
  stored = mergeTrace(stored, gateTrace(60 * 60_000, 'no-tab')) ?? stored;
  assert.equal(traceRecords(stored).claude?.failed, t403);
  // A later success moves the 403 into `failed`; a gate after that keeps both.
  const ok = trace({ at: 70 * 60_000 });
  stored = mergeTrace(stored, ok) ?? stored;
  assert.equal(stored.failed.claude, t403);
  assert.equal(stored.attempt.claude, undefined);
  stored = mergeTrace(stored, gateTrace(75 * 60_000, 'no-tab')) ?? stored;
  const records = traceRecords(stored).claude;
  assert.equal(records?.attempt, ok, 'the last real read worked');
  assert.equal(records?.failed, t403, 'and the earlier failure is still there');
});

test('repeats: only the seen time moves; Mac sync triggers alternate without defeating that', () => {
  const first = trace({ provider: 'mac-sync', trigger: 'reading', at: 0 });
  const stored = mergeTrace(emptyTraces(), first);
  assert.ok(stored);
  const repeat = trace({ provider: 'mac-sync', trigger: 'alarm', at: 4 * 60_000 });
  assert.equal(mergeTrace(stored, repeat), null, 'reading/alarm alternation is the same shape for mac-sync');
  const touched = touchTrace(stored, repeat);
  assert.equal(touched?.last['mac-sync']?.seen, 4 * 60_000);
  assert.equal(touched && lastSeen(touched.last['mac-sync'] as ReadTrace), 4 * 60_000);
  assert.equal(touched && touchTrace(touched, repeat), null, 'nothing new');
  // Providers keep the trigger in the shape.
  assert.notEqual(traceShape(trace({ trigger: 'alarm' })), traceShape(trace({ trigger: 'refresh' })));
});
