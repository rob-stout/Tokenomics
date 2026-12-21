/**
 * The `mac-sync` read trace: one per exchange with the Mac's native host.
 */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { installMockChrome } from './__mocks__/chrome';
import { BRIDGE_SCHEMA_VERSION } from './bridge-types';
import { sendBridgeBatch } from './bridge';
import { firstFailureIndex, setTraceSink, type ReadTrace } from './read-trace-core';

async function traceOf(send: () => Promise<unknown>): Promise<ReadTrace> {
  const seen: ReadTrace[] = [];
  setTraceSink((t) => seen.push(t));
  try {
    await send();
  } finally {
    setTraceSink(null);
  }
  assert.equal(seen.length, 1);
  return seen[0] as ReadTrace;
}

const steps = (t: ReadTrace) => t.steps.map((s) => `${s.step} ${s.result}${typeof s.detail === 'string' ? ` (${s.detail})` : ''}`);
const firstFailure = (t: ReadTrace) => t.steps[firstFailureIndex(t) ?? -1]?.step;

test('mac-sync: a good exchange', async () => {
  installMockChrome({
    nativeMessageResponse: { ok: true, bridgeSchemaVersion: BRIDGE_SCHEMA_VERSION, macAppVersion: '2.10.6', nativeSnapshots: [], commands: [] },
  });
  const t = await traceOf(() => sendBridgeBatch('settings', 'popup-open'));
  assert.equal(t.provider, 'mac-sync');
  assert.equal(t.trigger, 'popup-open');
  assert.equal(t.ok, true);
  assert.deepEqual(steps(t), ['consent ok', 'snapshots ok', 'host ok', 'reply ok', 'store ok']);
  assert.equal(t.steps[1]?.detail, 0, 'a count of readings, never their content');
});

test('mac-sync: no native host installed fails at the host step', async () => {
  installMockChrome({ nativeMessageError: 'Specified native messaging host not found.' });
  const t = await traceOf(() => sendBridgeBatch('heartbeat'));
  assert.equal(t.trigger, 'alarm');
  assert.equal(t.ok, false);
  assert.deepEqual(steps(t), ['consent ok', 'snapshots ok', 'host sync-failed (no-host)', 'store ok']);
  assert.equal(firstFailure(t), 'host');
  assert.ok(!JSON.stringify(t).includes('Specified'), 'the browser’s message text is not kept');
});

test('mac-sync: the host answers with an error frame; fails at the reply', async () => {
  installMockChrome({ nativeMessageResponse: { ok: false, error: 'bridge folder missing at /Users/someone' } });
  const t = await traceOf(() => sendBridgeBatch('snapshot'));
  assert.equal(t.trigger, 'reading');
  assert.deepEqual(steps(t), ['consent ok', 'snapshots ok', 'host ok', 'reply sync-failed (host-error)', 'store ok']);
  assert.equal(firstFailure(t), 'reply');
  assert.ok(!JSON.stringify(t).includes('someone'));
});

test('mac-sync: without consent only the presence ping goes out', async () => {
  installMockChrome({ consent: false, nativeMessageResponse: { ok: true } });
  const t = await traceOf(() => sendBridgeBatch('ping'));
  assert.equal(t.trigger, 'startup');
  assert.deepEqual(steps(t), ['consent no-consent', 'host ok', 'reply ok']);
});
