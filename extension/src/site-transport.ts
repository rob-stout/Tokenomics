/**
 * Which transport a cookie reader uses, and the "open the site to update"
 * state when the Safari build has no tab to read through.
 *
 * Chrome and Edge: always the background's own fetch (`directFetch`), as
 * before; nothing is stored. Safari: the request runs in an open tab of the
 * site (tab-fetch.ts). With no usable tab the reader doesn't run at all, so
 * the last reading stays and nothing is ever marked signed out because a
 * cookie-less request came back unauthenticated.
 */

import browser from 'webextension-polyfill';
import { directFetch, type SiteFetch } from './site-fetch';
import type { TabReadProvider } from './site-requests';
import { siteTabStateKey, type TabReadState } from './site-tab-state';
import { openSiteTab, tabFetch } from './tab-fetch';
import { setProviderData } from './storage';

// Set by build.mjs (and build-tests.mjs for node). Used directly so esbuild
// drops the Safari route from the Chrome and Edge bundles.
declare const __SAFARI_BUILD__: boolean;

export type SiteAccess = { ok: true; siteFetch: SiteFetch } | { ok: false; state: TabReadState };

async function safariAccess(provider: TabReadProvider): Promise<SiteAccess> {
  const tab = await openSiteTab(provider);
  if ('state' in tab) return { ok: false, state: tab.state };
  return { ok: true, siteFetch: tabFetch(provider, tab.tabId) };
}

async function backgroundAccess(): Promise<SiteAccess> {
  return { ok: true, siteFetch: directFetch };
}

/**
 * The fetch a reader should use now, or why it can't read right now. Chosen
 * once at build time, so the Chrome and Edge bundles carry no in-tab
 * transport (tab-fetch.ts); only inert tables and strings that a false build
 * flag never reaches.
 */
export const siteAccessFor: (provider: TabReadProvider) => Promise<SiteAccess> = __SAFARI_BUILD__
  ? safariAccess
  : backgroundAccess;

// Writes for one provider go out in the order they were asked for, so a
// slower earlier write can't land after (and undo) a later one.
const pendingWrites = new Map<TabReadProvider, Promise<void>>();

async function writeSiteTabState(provider: TabReadProvider, state: TabReadState | null): Promise<void> {
  const key = siteTabStateKey(provider);
  // Consent-gated like every reading: nothing is written before the user agrees.
  if (state) await setProviderData({ [key]: state });
  else await browser.storage.local.remove(key);
}

/**
 * One key per provider, written whole (no read-modify-write), so concurrent
 * polls of different providers can't overwrite each other's state.
 */
function updateSiteTabState(provider: TabReadProvider, state: TabReadState | null): Promise<void> {
  const previous = pendingWrites.get(provider) ?? Promise.resolve();
  const write = previous.then(() => writeSiteTabState(provider, state));
  pendingWrites.set(provider, write.catch(() => undefined));
  return write;
}

async function noStateOutsideSafari(): Promise<void> {}

/** Safari: remember that this provider is waiting for its site to be opened or reloaded. */
export const noteSiteTabState: (provider: TabReadProvider, state: TabReadState) => Promise<void> = __SAFARI_BUILD__
  ? updateSiteTabState
  : noStateOutsideSafari;

/** Safari: a read went through a tab, so the provider isn't waiting any more. */
export const clearSiteTabState: (provider: TabReadProvider) => Promise<void> = __SAFARI_BUILD__
  ? (provider) => updateSiteTabState(provider, null)
  : noStateOutsideSafari;
