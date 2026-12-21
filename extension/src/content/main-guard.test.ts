import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { GEMINI_MAIN_VERSION, mainGuardStarts, takeoverVersion } from './main-guard';

test('main guard: starts on an empty or older page, not beside a same-or-newer copy', () => {
  assert.equal(mainGuardStarts(undefined, GEMINI_MAIN_VERSION), true);
  assert.equal(mainGuardStarts(true, GEMINI_MAIN_VERSION), true, 'a copy from before versioning');
  assert.equal(mainGuardStarts(1, 2), true);
  assert.equal(mainGuardStarts(2, 2), false);
  assert.equal(mainGuardStarts(3, 2), false);
  assert.equal(mainGuardStarts('2', 2), true, 'only a number counts');
});

test('main guard: a takeover message needs our tag and a numeric version', () => {
  assert.equal(takeoverVersion({ tag: 't', kind: 'MAIN_TAKEOVER', version: 3 }, 't'), 3);
  assert.equal(takeoverVersion({ tag: 'x', kind: 'MAIN_TAKEOVER', version: 3 }, 't'), null);
  assert.equal(takeoverVersion({ tag: 't', kind: 'MAIN_TAKEOVER', version: '3' }, 't'), null);
  assert.equal(takeoverVersion({ tag: 't', kind: 'MAIN_TAKEOVER', version: Infinity }, 't'), null);
  assert.equal(takeoverVersion(null, 't'), null);
});
