/**
 * The stored consent record, readable without webextension-polyfill so bridge.ts
 * (which must stay polyfill-free for its tests) can gate on it too.
 */

// Bump CONSENT_VERSION whenever the disclosure's substance changes — users
// who agreed to an older version are asked again.
// v2: added Suno (in-page read of suno.com's session cookie), Udio, and
// user-pasted API keys for ElevenLabs / Leonardo. Neither shipped before v2.
// v3: captured sign-in tokens kept in memory only, pasted API keys encrypted,
// and the ChatGPT point now says exact numbers come first.
export const CONSENT_VERSION = 3;

export const CONSENT_KEY = 'consent';

/** True when `raw` (the stored `consent` value) records agreement to the current disclosure. */
export function isConsentGranted(raw: unknown): boolean {
  const version = (raw as { version?: unknown } | null | undefined)?.version;
  return typeof version === 'number' && version >= CONSENT_VERSION;
}
