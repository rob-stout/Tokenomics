import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createConsentGate, gateSignal } from './consent-gate';

const TAG = '__tag__';

test('D3: the MAIN-world gate starts closed and only GO opens it', () => {
  const gate = createConsentGate();
  assert.equal(gate.allowed, false, 'nothing may be read before the relay says the user agreed');
  assert.equal(gate.apply('READY'), false);
  assert.equal(gate.allowed, false);
  assert.equal(gate.apply('GO'), true, 'first GO opens it');
  assert.equal(gate.apply('GO'), false, 'a repeated GO is not a new opening');
  assert.equal(gate.allowed, true);
  assert.equal(gate.apply('STOP'), false);
  assert.equal(gate.allowed, false, '"Stop reading" closes it again');
  assert.equal(gate.apply('GO'), true);
});

test('D3: gate signals are only read from messages with our tag', () => {
  assert.equal(gateSignal({ tag: TAG, kind: 'GO' }, TAG), 'GO');
  assert.equal(gateSignal({ tag: TAG, kind: 'STOP' }, TAG), 'STOP');
  assert.equal(gateSignal({ tag: TAG, kind: 'READY' }, TAG), 'READY');
  assert.equal(gateSignal({ tag: 'other', kind: 'GO' }, TAG), null);
  assert.equal(gateSignal({ tag: TAG, kind: 'GEMINI_USAGE' }, TAG), null);
  assert.equal(gateSignal(null, TAG), null);
  assert.equal(gateSignal('GO', TAG), null);
});
