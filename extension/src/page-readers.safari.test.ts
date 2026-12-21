import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { askPageReadersToReadNow, createPageReadWaiters, describePageReads, type PageReaderTabsApi } from './page-readers';

const GEMINI = 'https://gemini.google.com/*';
const SUNO = 'https://suno.com/*';
const OUTCOME = { site: 'gemini', consent: true, mainWorld: 'answered', read: 'http-400', relay: 'skipped' } as const;

// ── Safari's tabs.query({ url }) coming back empty ───────────────────────────

test('tabs: an empty URL query falls back to every tab, matched on its own url', async () => {
  const waiters = createPageReadWaiters();
  const sent: number[] = [];
  const all = [
    { id: 1, incognito: false, url: 'https://gemini.google.com/app/abc' },
    { id: 2, incognito: false, url: 'https://suno.com/create' },
    { id: 3, incognito: false }, // a site without access: no url
    { id: 4, incognito: false, url: 'https://gemini.google.com.evil.example/' },
  ];
  const api: PageReaderTabsApi = {
    query: async ({ url }) => (url === undefined ? all : []),
    async sendMessage(tabId, message) {
      sent.push(tabId);
      setTimeout(() => waiters.settle(tabId, undefined, { id: message.id, outcome: OUTCOME }), 1);
    },
  };
  const summary = await askPageReadersToReadNow(api, waiters, { timeoutMs: 1_000 });
  assert.deepEqual(sent.sort(), [1, 2]);
  assert.deepEqual(summary.queries, [
    { pattern: GEMINI, found: 1, fallback: { total: 4, withUrl: 3 } },
    { pattern: SUNO, found: 1, fallback: { total: 4, withUrl: 3 } },
  ]);
  assert.match(describePageReads(summary), /^gemini\.google\.com: url query 0; all tabs 4, 3 with url, 1 on the site; tab 1: /);
});

test('tabs: a URL query that throws also falls back, and says so', async () => {
  const api: PageReaderTabsApi = {
    query: async ({ url }) => {
      if (url !== undefined) throw new Error('no');
      return [];
    },
    sendMessage: async () => undefined,
  };
  const summary = await askPageReadersToReadNow(api, createPageReadWaiters(), { timeoutMs: 10, patterns: [SUNO] });
  assert.equal(describePageReads(summary), 'suno.com: query threw Error: no; all tabs 0, 0 with url, 0 on the site');
});

