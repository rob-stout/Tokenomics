/**
 * Safari only: which cookie providers are waiting for their site to be opened
 * or reloaded before they can be read (written by site-transport.ts, read by
 * the popup). Pure, so the popup can use it without the background's code.
 *
 * One storage key per provider (`siteTabState.claude`, …): polls of different
 * providers run at the same time (start-up, Refresh, alarms due together),
 * and a single shared object written read-modify-write lost their updates.
 */

import { isTabReadProvider, TAB_READ_PROVIDERS, type TabReadProvider } from './site-requests';
import type { ProviderId } from './types';

/** Why a Safari reader couldn't run: no tab of the site, or one Safari won't script until it reloads. */
export type TabReadState = 'no-tab' | 'needs-reload';

const SITE_TAB_STATE_PREFIX = 'siteTabState.';
export type SiteTabStates = Partial<Record<ProviderId, TabReadState>>;

/** The storage key holding one provider's state. */
export function siteTabStateKey(provider: TabReadProvider): string {
  return `${SITE_TAB_STATE_PREFIX}${provider}`;
}

/** Every provider's key, for one `storage.local.get`. */
export const SITE_TAB_STATE_KEYS: readonly string[] = TAB_READ_PROVIDERS.map(siteTabStateKey);

/** The provider a storage key belongs to, or null for any other key. */
export function providerOfSiteTabStateKey(key: string): TabReadProvider | null {
  if (!key.startsWith(SITE_TAB_STATE_PREFIX)) return null;
  const id = key.slice(SITE_TAB_STATE_PREFIX.length);
  return isTabReadProvider(id) ? id : null;
}

/** A stored value cleaned to a known state (anything else is "not waiting"). */
export function parseTabReadState(raw: unknown): TabReadState | null {
  return raw === 'no-tab' || raw === 'needs-reload' ? raw : null;
}

/** The states in a `storage.local.get(SITE_TAB_STATE_KEYS)` result. */
export function parseSiteTabStates(items: Record<string, unknown>): SiteTabStates {
  const out: SiteTabStates = {};
  for (const [key, raw] of Object.entries(items)) {
    const provider = providerOfSiteTabStateKey(key);
    const state = parseTabReadState(raw);
    if (provider && state) out[provider] = state;
  }
  return out;
}

/** `states` with the providers whose keys are in `changes` updated (storage.onChanged). */
export function applySiteTabStateChanges(
  states: SiteTabStates,
  changes: Record<string, { newValue?: unknown }>,
): SiteTabStates {
  let next = states;
  for (const [key, change] of Object.entries(changes)) {
    const provider = providerOfSiteTabStateKey(key);
    if (!provider) continue;
    next = { ...next };
    const state = parseTabReadState(change.newValue);
    if (state) next[provider] = state;
    else delete next[provider];
  }
  return next;
}
