/**
 * Safari only: which cookie providers are waiting for their site to be opened
 * or reloaded before they can be read (written by site-transport.ts, read by
 * the popup). Pure, so the popup can use it without the background's code.
 */

import { isTabReadProvider } from './site-requests';
import type { ProviderId } from './types';

/** Why a Safari reader couldn't run: no tab of the site, or one Safari won't script until it reloads. */
export type TabReadState = 'no-tab' | 'needs-reload';

export const SITE_TAB_STATE_KEY = 'siteTabState';
export type SiteTabStates = Partial<Record<ProviderId, TabReadState>>;

/** The stored states, cleaned to known values (read by the popup too). */
export function parseSiteTabStates(raw: unknown): SiteTabStates {
  if (typeof raw !== 'object' || raw === null) return {};
  const out: SiteTabStates = {};
  for (const [id, state] of Object.entries(raw as Record<string, unknown>)) {
    if (isTabReadProvider(id) && (state === 'no-tab' || state === 'needs-reload')) out[id] = state;
  }
  return out;
}

