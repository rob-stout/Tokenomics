/**
 * Which sites each provider's reader needs, and whether the browser has let us
 * use them.
 *
 * Why this exists: Chrome and Edge grant every manifest `host_permissions`
 * entry at install. Safari grants them one website at a time, and only asks
 * when the user visits that site. API hosts the user never opens as a page
 * (api.leonardo.ai, api.us.elevenlabs.io, cloud.leonardo.ai) stay at "Ask"
 * forever, so their reads fail. The popup asks for them from a button instead.
 *
 * Pure apart from the injected permissions API, so it runs under node tests.
 */

import type { ProviderId } from './types';

declare const __SAFARI_BUILD__: boolean | undefined;

/**
 * True in the `--safari` build (build.mjs defines it for every bundle). Only
 * Safari grants sites one by one, so Chrome and Edge never see the access
 * prompts. Safe under node tests (global undefined).
 */
export const SAFARI_BUILD: boolean = typeof __SAFARI_BUILD__ !== 'undefined' && __SAFARI_BUILD__ === true;

/**
 * Every host a provider's reader talks to: the site's page host plus any API
 * host. Together these are exactly the manifest's `host_permissions` (a test
 * holds the two in step).
 */
export const PROVIDER_ORIGINS: Partial<Record<ProviderId, readonly string[]>> = {
  claude: ['https://claude.ai/*'],
  chatgpt: ['https://chatgpt.com/*'],
  midjourney: ['https://www.midjourney.com/*'],
  geminiConsumer: ['https://gemini.google.com/*'],
  elevenlabs: ['https://elevenlabs.io/*', 'https://api.us.elevenlabs.io/*'],
  grok: ['https://grok.com/*'],
  perplexity: ['https://www.perplexity.ai/*'],
  leonardo: ['https://app.leonardo.ai/*', 'https://api.leonardo.ai/*', 'https://cloud.leonardo.ai/*'],
  suno: ['https://suno.com/*'],
  udio: ['https://www.udio.com/*'],
};

/** The slice of `browser.permissions` this module uses (injected for tests). */
export interface PermissionsApi {
  contains(permissions: { origins: string[] }): Promise<boolean>;
}

/** The provider's origins the browser hasn't granted yet (empty when all are). */
export async function missingOrigins(provider: ProviderId, permissions: PermissionsApi): Promise<string[]> {
  const origins = PROVIDER_ORIGINS[provider] ?? [];
  // One host at a time: `contains` answers for the whole list, and we need to
  // know which ones are missing (only those go in the request).
  const granted = await Promise.all(
    origins.map((origin) => permissions.contains({ origins: [origin] }).catch(() => false)),
  );
  return origins.filter((_, i) => !granted[i]);
}

/** Providers that use any of these origins (e.g. the ones a new grant covers). */
export function providersForOrigins(origins: readonly string[]): ProviderId[] {
  const wanted = new Set(origins);
  return (Object.keys(PROVIDER_ORIGINS) as ProviderId[]).filter((provider) =>
    (PROVIDER_ORIGINS[provider] ?? []).some((origin) => wanted.has(origin)),
  );
}

/** "https://api.leonardo.ai/*" → "api.leonardo.ai", for copy that names the sites. */
export function hostOf(origin: string): string {
  return origin.replace(/^[a-z-]+:\/\//, '').replace(/\/.*$/, '');
}

/** "a", "a and b", "a, b and c", for copy that names the sites. */
export function joinHosts(hosts: readonly string[]): string {
  if (hosts.length <= 1) return hosts[0] ?? '';
  return `${hosts.slice(0, -1).join(', ')} and ${hosts[hosts.length - 1]}`;
}
