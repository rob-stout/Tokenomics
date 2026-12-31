// Must be imported before anything that imports the polyfill.
import '../__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { describeIncognitoFlags, describeTrace, failedStatus, READ_PROVIDERS, readResult } from './read-checks';
import { WEB_PROVIDERS } from '../popup/popup-logic';

const trace = {
  tabs: 2,
  used: 1,
  refused: ['#0: Error: Invalid call to scripting.executeScript(). Could not execute script on this tab.'],
  requests: ['GET /api/organizations 200', 'GET /api/organizations/{id}/usage 403'],
};

test('read lines cover every web provider', () => {
  assert.deepEqual([...READ_PROVIDERS].sort(), [...WEB_PROVIDERS].sort());
});

test('a fresh reading says so, with tab count, tab used and each request', () => {
  const r = readResult('claude', { outcome: 'fresh' }, { tabs: 1, used: 0, refused: [], requests: ['GET /api/organizations 200'] }, 12);
  assert.deepEqual(r, {
    name: 'read.claude',
    status: 'ok',
    detail: 'fresh reading — tabs 1, used #0; GET /api/organizations 200',
    ms: 12,
  });
});

test('no tab and a tab that needs a reload are plain outcomes, not failures', () => {
  assert.equal(readResult('grok', { outcome: 'no-tab' }, { tabs: 0, used: null, refused: [], requests: [] }, 1).detail, 'no tab open — tabs 0');
  const reload = readResult('udio', { outcome: 'needs-reload' }, { ...trace, used: null, requests: [] }, 1);
  assert.equal(reload.status, 'ok');
  assert.match(reload.detail, /^tab needs reload — tabs 2, refused #0: Error: Invalid call/);
});

test('a failure names the HTTP status that broke it and the error', () => {
  const r = readResult('claude', { error: Object.assign(new Error('usage fetch failed: 403'), { name: 'Error' }) }, trace, 3);
  assert.equal(r.status, 'fail');
  assert.match(r.detail, /^failed \(403\) Error: usage fetch failed: 403 — tabs 2, used #1/);
  assert.equal(failedStatus({ ...trace, requests: ['GET /x 200'] }), null);
  assert.match(readResult('midjourney', { error: new TypeError('Load failed') }, null, 0).detail, /^failed \(no HTTP status\) TypeError: Load failed$/);
});

test('describeTrace is empty without a trace (Chrome, or a reader without tabs)', () => {
  assert.equal(describeTrace(null), '');
});

test('the private-window flag line counts true, false and missing, nothing else', () => {
  assert.equal(describeIncognitoFlags([{ incognito: false }, { incognito: false }, { incognito: true }, {}, { incognito: 'yes' }]), 'true 1, false 2, missing 2');
});
