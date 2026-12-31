// Must be imported before anything that imports the polyfill (storage.ts).
import '../__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createPrivacyCheck, isNotPrivateAnswer } from './may-read';

const NOT_PRIVATE = { kind: 'TAB_PRIVACY', private: false };

test('privacy: the browser flag decides when it is set, without asking the background', async () => {
  let asked = 0;
  const ask = async () => ((asked += 1), NOT_PRIVATE);
  assert.equal(await createPrivacyCheck(() => true, ask)(), true);
  assert.equal(await createPrivacyCheck(() => false, ask)(), false);
  assert.equal(asked, 0);
});

test('privacy: with no flag, the background answers once and the answer is kept', async () => {
  let asked = 0;
  const check = createPrivacyCheck(() => undefined, async () => ((asked += 1), NOT_PRIVATE));
  assert.equal(await check(), false);
  assert.equal(await check(), false);
  assert.equal(asked, 1, 'one round-trip for the page');
  const privateTab = createPrivacyCheck(() => undefined, async () => ({ kind: 'TAB_PRIVACY', private: true }));
  assert.equal(await privateTab(), true);
});

test('privacy: no flag and no clear answer counts as private (fails closed)', async () => {
  // The background drops a private tab's message and only acknowledges it.
  assert.equal(await createPrivacyCheck(() => undefined, async () => ({ kind: 'ACK' }))(), true);
  // An orphaned copy: its extension is gone.
  assert.equal(await createPrivacyCheck(() => undefined, () => Promise.reject(new Error('Extension context invalidated.')))(), true);
  // No answer in time.
  assert.equal(await createPrivacyCheck(() => undefined, () => new Promise(() => undefined), 20)(), true);
  // A flag that throws is no flag.
  assert.equal(await createPrivacyCheck(() => { throw new Error('x'); }, async () => ({ kind: 'ACK' }))(), true);
});

test('privacy: a missing answer is asked again later, not kept as private for good', async () => {
  let answer: unknown;
  const check = createPrivacyCheck(() => undefined, async () => answer);
  assert.equal(await check(), true, 'no listener answered');
  answer = NOT_PRIVATE;
  assert.equal(await check(), false);
});

test('privacy: only the exact "not private" answer counts', () => {
  assert.equal(isNotPrivateAnswer(NOT_PRIVATE), true);
  for (const r of [{ kind: 'TAB_PRIVACY', private: 'false' }, { kind: 'ACK' }, { private: false }, null, undefined]) {
    assert.equal(isNotPrivateAnswer(r), false);
  }
});
