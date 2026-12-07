/**
 * How one read of a provider ended, when it didn't throw. Failures (network,
 * unexpected answer, rate limit) still throw, so Refresh can name them.
 */
export type ReadOutcome =
  /** A new reading was stored. */
  | 'fresh'
  /** Safari: no tab of the site is open, so nothing was read; the last reading stays. */
  | 'no-tab'
  /** Safari: a tab is open but Safari won't run scripts in it until it reloads. */
  | 'needs-reload'
  /** The site said the user is signed out (stored, the popup shows it). */
  | 'signed-out'
  /** Skipped: the site rate-limited us and the backoff hasn't run out. */
  | 'backoff'
  /** Skipped: the user hasn't agreed on the consent screen. */
  | 'no-consent'
  /** Skipped: nothing to read with yet (no token, key or session). */
  | 'no-credentials'
  /** ChatGPT: no exact reading, so the local estimate (or nothing) was kept. */
  | 'estimate';
