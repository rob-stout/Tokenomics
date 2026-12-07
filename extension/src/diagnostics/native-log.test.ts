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
