// Must be imported before anything that imports the polyfill (site-transport → storage).
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { clearSiteTabState, noteSiteTabState, siteAccessFor } from './site-transport';
import { directFetch } from './site-fetch';
import { applySiteTabStateChanges, parseSiteTabStates, SITE_TAB_STATE_KEYS } from './site-tab-state';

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
  assert.equal(SITE_TAB_STATE_KEYS.some((key) => key in mockLocal.data), false);
});

test('stored tab states are read back cleaned to known providers and states', () => {
  assert.deepEqual(parseSiteTabStates({ 'siteTabState.claude': 'no-tab', 'siteTabState.leonardo': 'needs-reload' }), {
    claude: 'no-tab',
    leonardo: 'needs-reload',
  });
  assert.deepEqual(
    parseSiteTabStates({ 'siteTabState.suno': 'no-tab', 'siteTabState.claude': 'later', 'siteTabState.grok': 1, claude: 'no-tab' }),
    {},
  );
  assert.deepEqual(parseSiteTabStates({}), {});
});

test('one key per provider: a change to one leaves the others as they are', () => {
  assert.equal(SITE_TAB_STATE_KEYS.length, 7);
  const before = { claude: 'no-tab', grok: 'needs-reload' } as const;
  assert.deepEqual(
    applySiteTabStateChanges(before, {
      'siteTabState.claude': { newValue: undefined },
      'siteTabState.udio': { newValue: 'no-tab' },
      claudeSnapshot: { newValue: {} },
    }),
    { grok: 'needs-reload', udio: 'no-tab' },
  );
  // Unrelated changes hand back the same object (no re-render).
  assert.equal(applySiteTabStateChanges(before, { claudeSnapshot: { newValue: {} } }), before);
});
