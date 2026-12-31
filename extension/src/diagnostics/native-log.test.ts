// Must be imported before anything that imports the polyfill (auto-run → checks → storage).
import '../__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { autoRunDue, SELF_TEST_MIN_GAP_MS } from './auto-run';
import { capLine, NATIVE_LINE_MAX, nativeLog, newRunId, sendToNativeHandler, type NativeDiagnosticsMessage } from './native-log';

function recorder(behaviour: 'ok' | 'reject' | 'hang' = 'ok') {
  const sent: NativeDiagnosticsMessage[] = [];
  const send = (message: NativeDiagnosticsMessage) => {
    sent.push(message);
    if (behaviour === 'reject') return Promise.reject(new Error('no handler'));
    if (behaviour === 'hang') return new Promise<never>(() => undefined);
    return Promise.resolve({ ok: true });
  };
  return { sent, send };
}

test('native log: lines are numbered from 1 and the run closes with the total', async () => {
  const { sent, send } = recorder();
  const log = nativeLog('page-x', send);
  await log.line('page.crypto.digest: ok — 32 bytes (1 ms)');
  await log.line('page.idb.open: ok — opened tokenomics-selftest (2 ms)');
  await log.done();
  assert.deepEqual(sent, [
    { kind: 'diagnostics', runId: 'page-x', seq: 1, line: 'page.crypto.digest: ok — 32 bytes (1 ms)' },
    { kind: 'diagnostics', runId: 'page-x', seq: 2, line: 'page.idb.open: ok — opened tokenomics-selftest (2 ms)' },
    { kind: 'diagnostics', runId: 'page-x', done: true, total: 2 },
  ]);
});

test('native log: a failing or silent handler never throws and never holds up the self-test', async () => {
  const failing = nativeLog('r', recorder('reject').send);
  await failing.line('a');
  await failing.done();
  const started = Date.now();
  const silent = nativeLog('r', recorder('hang').send, 20);
  await silent.line('b');
  assert.ok(Date.now() - started < 1_000);
});

test('native log: lines go out one at a time, in order, even when nobody waits', async () => {
  const sent: NativeDiagnosticsMessage[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const send = async (message: NativeDiagnosticsMessage) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    sent.push(message);
    inFlight -= 1;
  };
  const log = nativeLog('r', send);
  for (let i = 0; i < 30; i += 1) void log.line(`line ${i}`);
  await log.done();
  assert.equal(maxInFlight, 1);
  assert.equal(sent.length, 31);
  assert.deepEqual(
    sent.slice(0, 30).map((m) => ('seq' in m ? m.seq : 0)),
    Array.from({ length: 30 }, (_, i) => i + 1),
  );
});

test('native log: a stuck send only delays the next line, it doesn\u2019t drop it', async () => {
  const sent: NativeDiagnosticsMessage[] = [];
  let first = true;
  const send = (message: NativeDiagnosticsMessage) => {
    sent.push(message);
    if (first) {
      first = false;
      return new Promise<never>(() => undefined);
    }
    return Promise.resolve();
  };
  const log = nativeLog('r', send, 10);
  void log.line('a');
  await log.line('b');
  // The stuck 'a' is tried once more (and gets through), then 'b'.
  assert.deepEqual(sent.map((m) => ('line' in m ? m.line : 'done')), ['a', 'a', 'b']);
});

test('native log: lines are kept to one line and capped', () => {
  assert.equal(capLine('a\n  b\tc '), 'a b c');
  const long = capLine('x'.repeat(2_000));
  assert.equal(long.length, NATIVE_LINE_MAX);
  assert.ok(long.endsWith('…'));
});

test('native log: run ids say who started the run', () => {
  const now = new Date('2026-12-06T10:15:30.123Z');
  assert.match(newRunId('auto', now), /^auto-20261206T101530Z-[a-z0-9]{1,4}$/);
  assert.match(newRunId('page', now), /^page-20261206T101530Z-/);
});

test('native log: outside the Safari build nothing is sent (Chrome would start the bridge host)', async () => {
  await assert.rejects(sendToNativeHandler({ kind: 'diagnostics', runId: 'r', seq: 1, line: 'x' }), /Safari only/);
});

test('auto run: due at first start, then not again until the period has passed', () => {
  const t = 1_000_000_000;
  assert.equal(autoRunDue(undefined, t), true);
  assert.equal(autoRunDue('garbage', t), true);
  assert.equal(autoRunDue(t, t + 60_000), false);
  assert.equal(autoRunDue(t, t + SELF_TEST_MIN_GAP_MS), true);
  // A clock set back doesn't block runs.
  assert.equal(autoRunDue(t, t - 1), true);
});

test('native log: a line that fails once is sent again; one that never goes out is listed in done', async () => {
  const sent: NativeDiagnosticsMessage[] = [];
  const failures = new Map<number, number>([[2, 1], [3, 99]]);
  const send = async (message: NativeDiagnosticsMessage) => {
    const seq = 'seq' in message ? message.seq : 0;
    const left = failures.get(seq) ?? 0;
    if (left > 0) {
      failures.set(seq, left - 1);
      throw new Error('dropped');
    }
    sent.push(message);
  };
  const log = nativeLog('r', send);
  for (const text of ['a', 'b', 'c', 'd']) void log.line(text);
  await log.done();
  assert.deepEqual(
    sent.map((m) => ('seq' in m ? m.seq : 'done')),
    [1, 2, 4, 'done'],
  );
  assert.deepEqual(sent.at(-1), { kind: 'diagnostics', runId: 'r', done: true, total: 4, missing: [3] });
});

test('native log: a send that times out is retried once', async () => {
  let calls = 0;
  const send = (message: NativeDiagnosticsMessage) => {
    calls += 1;
    return calls === 1 && 'seq' in message ? new Promise<never>(() => undefined) : Promise.resolve();
  };
  const sent: NativeDiagnosticsMessage[] = [];
  const log = nativeLog('r', (m) => send(m).then(() => void sent.push(m)), 20);
  await log.line('a');
  await log.done();
  assert.equal(calls, 3);
  assert.deepEqual(sent.at(-1), { kind: 'diagnostics', runId: 'r', done: true, total: 1 });
});
