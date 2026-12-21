import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { askPageReadersToReadNow, createPageReadWaiters } from './page-readers';

/** Safari build: the all-tabs fallback leaves private-window tabs out of its counts too. */
test('safari: a private tab found only by the all-tabs fallback is not counted', async () => {
  const api = {
    async query({ url }: { url?: string }) {
      return url === undefined
        ? [{ id: 1, incognito: true, url: 'https://gemini.google.com/app' }, { id: 2, url: 'https://example.org/' }]
        : [];
    },
    async sendMessage() {
      return undefined;
    },
  };
  const summary = await askPageReadersToReadNow(api, createPageReadWaiters(), { timeoutMs: 10, patterns: ['https://gemini.google.com/*'] });
  assert.deepEqual(summary.queries, [{ pattern: 'https://gemini.google.com/*', found: 0, fallback: { total: 1, withUrl: 1 } }]);
  assert.deepEqual(summary.tabs, []);
});
