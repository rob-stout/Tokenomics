/**
 * What a pool needs that this extension doesn't have: one phrase, one short
 * why-line and the link(s) to get it, used word for word on every surface
 * (settings rows, the popup). The Mac app says the mirror image for the pools
 * only the extension can read ("Needs the browser extension").
 */

import { CURSOR_DOWNLOAD_URL, MAC_APP_URL } from './urls';
import { PROVIDER_META, type ProviderId } from './types';

export interface RequirementLink {
  label: string;
  href: string;
}

export interface Requirement {
  /** Short status: "Needs the Mac app". */
  phrase: string;
  /** One line on why, for surfaces with room. */
  why: string;
  links: RequirementLink[];
}

const GET_MAC_APP: RequirementLink = { label: 'Get the Mac app', href: MAC_APP_URL };
const GET_CURSOR: RequirementLink = { label: 'Get Cursor', href: CURSOR_DOWNLOAD_URL };

/** Pools only the Mac app reads, and what each needs. */
const MAC_ONLY: Partial<Record<ProviderId, Requirement>> = {
  codex: macApp('codex'),
  gemini: macApp('gemini'),
  copilot: macApp('copilot'),
  cursor: macApp('cursor'),
  grokBot: {
    phrase: 'Needs the Mac app and Cursor',
    why: 'Grok Bot is billed through Cursor, so the Mac app reads it with your Cursor sign-in.',
    links: [GET_MAC_APP, GET_CURSOR],
  },
};

function macApp(id: ProviderId): Requirement {
  return {
    phrase: 'Needs the Mac app',
    why: `${PROVIDER_META[id].displayName} is read on your Mac, where it's signed in.`,
    links: [GET_MAC_APP],
  };
}

/** What this pool needs from outside the extension, or null when the extension reads it itself. */
export function macRequirement(id: ProviderId): Requirement | null {
  return MAC_ONLY[id] ?? null;
}
