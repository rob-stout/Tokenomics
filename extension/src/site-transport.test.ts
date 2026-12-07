// Must be imported before anything that imports the polyfill (site-transport → storage).
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { clearSiteTabState, noteSiteTabState, siteAccessFor } from './site-transport';
import { directFetch } from './site-fetch';
import { parseSiteTabStates, SITE_TAB_STATE_KEY } from './site-tab-state';

test('Chrome and Edge: every reader gets the background’s own fetch, no tab involved', async () => {
  for (const provider of ['claude', 'chatgpt', 'leonardo'] as const) {
    const access = await siteAccessFor(provider);
    assert.deepEqual(access, { ok: true, siteFetch: directFetch });
  }
});

test('Chrome and Edge: no "open the site" state is ever stored', async () => {
  resetMockBrowser();
  await noteSiteTabState('claude', 'no-tab');
  await clearSiteTabState('claude');
  assert.equal(SITE_TAB_STATE_KEY in mockLocal.data, false);
});

test('stored tab states are read back cleaned to known providers and states', () => {
  assert.deepEqual(parseSiteTabStates({ claude: 'no-tab', leonardo: 'needs-reload' }), {
    claude: 'no-tab',
    leonardo: 'needs-reload',
  });
  assert.deepEqual(parseSiteTabStates({ suno: 'no-tab', claude: 'later', grok: 1 }), {});
  assert.deepEqual(parseSiteTabStates(null), {});
  assert.deepEqual(parseSiteTabStates('no-tab'), {});
});
