// The Safari build's tab states (__SAFARI_BUILD__ true, see build-tests.mjs).
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { resetSafari } from './__mocks__/safari-tabs';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { clearSiteTabState, noteSiteTabState, siteAccessFor } from './site-transport';
import { parseSiteTabStates, SITE_TAB_STATE_KEYS } from './site-tab-state';

const states = () => parseSiteTabStates(mockLocal.data);

/** Storage writes that each take a turn of the event loop, as real ones do. */
function slowStorage(): () => void {
  const area = mockLocal;
  const { set, remove, get } = area;
  const later = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 5));
  area.set = async (items) => {
    await later();
    return set.call(area, items);
  };
  area.remove = async (keys) => {
    await later();
    return remove.call(area, keys);
  };
  area.get = async (keys) => {
    await later();
    return get.call(area, keys);
  };
  return () => Object.assign(area, { set, remove, get });
}

test('safari: concurrent polls of different providers each keep their own state', async () => {
  resetMockBrowser();
  const restore = slowStorage();
  try {
    await noteSiteTabState('udio', 'no-tab');
    await Promise.all([
      noteSiteTabState('claude', 'no-tab'),
      noteSiteTabState('grok', 'needs-reload'),
      noteSiteTabState('perplexity', 'no-tab'),
      clearSiteTabState('udio'),
      noteSiteTabState('midjourney', 'needs-reload'),
    ]);
  } finally {
    restore();
  }
  assert.deepEqual(states(), { claude: 'no-tab', grok: 'needs-reload', perplexity: 'no-tab', midjourney: 'needs-reload' });
});

test('safari: writes for one provider land in the order they were made', async () => {
  resetMockBrowser();
  const restore = slowStorage();
  try {
    // Start-up finds no tab, then Refresh reads through the tab the user just opened.
    await Promise.all([noteSiteTabState('claude', 'no-tab'), clearSiteTabState('claude')]);
    assert.deepEqual(states(), {});
    await Promise.all([clearSiteTabState('claude'), noteSiteTabState('claude', 'needs-reload')]);
    assert.deepEqual(states(), { claude: 'needs-reload' });
  } finally {
    restore();
  }
});

test('safari: no state is written before consent', async () => {
  resetMockBrowser({ consent: false });
  await noteSiteTabState('claude', 'no-tab');
  assert.equal(SITE_TAB_STATE_KEYS.some((key) => key in mockLocal.data), false);
});

test('safari: siteAccessFor reads through an open tab, and says why when it can’t', async () => {
  resetSafari([]);
  assert.deepEqual(await siteAccessFor('claude'), { ok: false, state: 'no-tab' });
  resetSafari([{ id: 4, url: 'https://claude.ai/new', status: 'complete' }]);
  const access = await siteAccessFor('claude');
  assert.equal(access.ok, true);
});
