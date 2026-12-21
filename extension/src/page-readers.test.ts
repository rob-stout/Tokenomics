import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  askPageReadersToReadNow,
  isPageReadRequest,
  PAGE_READER_TAB_PATTERNS,
  type PageReaderTab,
  type PageReaderTabsApi,
} from './page-readers';

type Answer = 'done' | 'never' | 'no-receiver';

/** Tabs per URL pattern; each tab id answers as told (default: done). */
function fakeTabs(byPattern: Record<string, PageReaderTab[]>, answers: Record<number, Answer> = {}) {
  const queried: string[] = [];
  const sent: { tabId: number; message: unknown }[] = [];
  const api: PageReaderTabsApi = {
    async query({ url }) {
      queried.push(url);
      return byPattern[url] ?? [];
    },
    sendMessage(tabId, message) {
      sent.push({ tabId, message });
      const answer = answers[tabId] ?? 'done';
      if (answer === 'never') return new Promise(() => undefined);
      if (answer === 'no-receiver') {
        return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
      }
      return Promise.resolve({ kind: 'PAGE_READ_DONE' });
    },
  };
  return { api, queried, sent };
}

const GEMINI = 'https://gemini.google.com/*';
const SUNO = 'https://suno.com/*';

test('page readers: Refresh asks every open Gemini and Suno tab to read now', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }, { id: 2 }], [SUNO]: [{ id: 7 }] });
  const summary = await askPageReadersToReadNow(f.api, 1_000);
  assert.deepEqual([...f.queried].sort(), [...PAGE_READER_TAB_PATTERNS].sort());
  assert.deepEqual(f.sent.map((s) => s.tabId).sort(), [1, 2, 7]);
  for (const s of f.sent) assert.deepEqual(s.message, { kind: 'PAGE_READ_NOW' });
  assert.deepEqual(summary, { asked: 3, answered: 3 });
});

test('page readers: no tab open → nothing is sent and it resolves straight away', async () => {
  const f = fakeTabs({});
  const started = Date.now();
  assert.deepEqual(await askPageReadersToReadNow(f.api, 5_000), { asked: 0, answered: 0 });
  assert.equal(f.sent.length, 0);
  assert.ok(Date.now() - started < 1_000);
});

test('page readers: a tab that never answers is given up on after the timeout, without failing', async () => {
  const f = fakeTabs({ [GEMINI]: [{ id: 1 }], [SUNO]: [{ id: 2 }] }, { 1: 'never' });
  const started = Date.now();
  const summary = await askPageReadersToReadNow(f.api, 30);
  assert.ok(Date.now() - started < 1_000, 'a dead tab must not hold the spinner');
  assert.deepEqual(summary, { asked: 2, answered: 1 });
});

test('page readers: a tab with no listener (loaded before the extension) does not reject', async () => {
  const f = fakeTabs({ [SUNO]: [{ id: 3 }] }, { 3: 'no-receiver' });
  assert.deepEqual(await askPageReadersToReadNow(f.api, 1_000), { asked: 1, answered: 0 });
});

test('page readers: a failing tabs.query does not reject or stop the other site', async () => {
  const f = fakeTabs({ [SUNO]: [{ id: 4 }] });
  const api: PageReaderTabsApi = {
    query: (q) => (q.url === GEMINI ? Promise.reject(new Error('boom')) : f.api.query(q)),
    sendMessage: f.api.sendMessage,
  };
  assert.deepEqual(await askPageReadersToReadNow(api, 1_000), { asked: 1, answered: 1 });
});

test('page readers: private-window, discarded and id-less tabs are not asked', async () => {
  const f = fakeTabs({
    [GEMINI]: [{ id: 1, incognito: true }, { id: 2, discarded: true }, {}, { id: 3 }],
  });
  const summary = await askPageReadersToReadNow(f.api, 1_000);
  assert.deepEqual(f.sent.map((s) => s.tabId), [3]);
  assert.deepEqual(summary, { asked: 1, answered: 1 });
});

test('page readers: only PAGE_READ_NOW is treated as a read request', () => {
  assert.equal(isPageReadRequest({ kind: 'PAGE_READ_NOW' }), true);
  assert.equal(isPageReadRequest({ kind: 'REFRESH_REQUESTED' }), false);
  assert.equal(isPageReadRequest(null), false);
  assert.equal(isPageReadRequest(undefined), false);
  assert.equal(isPageReadRequest('PAGE_READ_NOW'), false);
});
