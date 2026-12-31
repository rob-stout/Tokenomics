import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import './__mocks__/browser';
import { answerToResponse, orderSiteTabs, pickSiteTab, TabFetchError, tracePath } from './tab-fetch';

const ORIGIN = 'https://claude.ai';

test('pickSiteTab prefers a loaded, active tab, then the most recently used', () => {
  const tabs = [
    { id: 1, url: `${ORIGIN}/a`, status: 'loading', active: true, lastAccessed: 50 },
    { id: 2, url: `${ORIGIN}/b`, status: 'complete', active: false, lastAccessed: 10 },
    { id: 3, url: `${ORIGIN}/c`, status: 'complete', active: false, lastAccessed: 20 },
    { id: 4, url: `${ORIGIN}/d`, status: 'complete', active: true, lastAccessed: 1 },
  ];
  assert.equal(pickSiteTab(tabs, ORIGIN), 4);
  assert.equal(pickSiteTab(tabs.slice(0, 3), ORIGIN), 3);
});

test('pickSiteTab skips discarded tabs, tabs without an id and other sites', () => {
  assert.equal(
    pickSiteTab(
      [
        { id: 1, url: `${ORIGIN}/a`, discarded: true },
        { url: `${ORIGIN}/b` },
        { id: 3, url: 'https://claude.ai.evil.example/' },
        { id: 4, url: 'https://chatgpt.com/' },
      ],
      ORIGIN,
    ),
    null,
  );
  assert.equal(pickSiteTab([], ORIGIN), null);
});

test('orderSiteTabs never picks a private-window tab, even the active, loaded one', () => {
  const tabs = [
    { id: 1, url: `${ORIGIN}/a`, status: 'complete', active: true, incognito: true, lastAccessed: 9 },
    { id: 2, url: `${ORIGIN}/b`, status: 'loading', incognito: false, lastAccessed: 1 },
  ];
  assert.deepEqual(orderSiteTabs(tabs, ORIGIN), [2]);
  assert.equal(pickSiteTab([tabs[0]!], ORIGIN), null);
});

test('answerToResponse rebuilds status, content type and bytes', async () => {
  const body = Buffer.from('{"ok":true}').toString('base64');
  const res = answerToResponse({ status: 200, contentType: 'application/json', bodyBase64: body });
  assert.equal(res.status, 200);
  assert.equal(res.ok, true);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.deepEqual(await res.json(), { ok: true });
});

test('answerToResponse keeps binary bodies intact (Grok gRPC-web)', async () => {
  const bytes = new Uint8Array([0, 0, 0, 0, 3, 255, 128, 1]);
  const res = answerToResponse({
    status: 200,
    contentType: 'application/grpc-web+proto',
    bodyBase64: Buffer.from(bytes).toString('base64'),
  });
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
});

test('answerToResponse passes sign-out statuses through for the reader to judge', () => {
  assert.equal(answerToResponse({ status: 403, contentType: null, bodyBase64: '' }).status, 403);
  assert.equal(answerToResponse({ status: 204, contentType: null, bodyBase64: '' }).status, 204);
});

test('answerToResponse turns an in-tab error or junk into TabFetchError', () => {
  assert.throws(() => answerToResponse({ error: 'TypeError: Load failed' }), TabFetchError);
  assert.throws(() => answerToResponse(undefined), TabFetchError);
  assert.throws(() => answerToResponse({ status: 0, bodyBase64: '' }), TabFetchError);
  assert.throws(() => answerToResponse({ status: 200 }), TabFetchError);
});

test('orderSiteTabs lists every usable tab in try order', () => {
  const tabs = [
    { id: 1, url: `${ORIGIN}/a`, status: 'complete', lastAccessed: 5 },
    { id: 2, url: `${ORIGIN}/b`, status: 'complete', active: true, lastAccessed: 1 },
    { id: 3, url: `${ORIGIN}/c`, status: 'loading', lastAccessed: 9 },
    { id: 4, url: 'https://chatgpt.com/' },
  ];
  assert.deepEqual(orderSiteTabs(tabs, ORIGIN), [2, 1, 3]);
});

test('tracePath hides ids and keeps the fixed path', () => {
  assert.equal(
    tracePath('/api/organizations/0f3c8a1e-1234-4abc-9def-0123456789ab/usage'),
    '/api/organizations/{id}/usage',
  );
  assert.equal(tracePath('/api/auth/session'), '/api/auth/session');
});
