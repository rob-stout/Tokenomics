import type { BackoffState } from './snapshot';

/**
 * Why a reader runs. `activity` = the user just used the site (a content script
 * saw a send/generate); `manual` = the user pressed Refresh.
 */
export type PollTrigger = 'install' | 'alarm' | 'manual' | 'activity';

/**
 * Only the user's own Refresh skips an active rate-limit backoff. Site activity
 * fires up to three times per message sent, so letting it through kept hitting
 * a site that had just answered 429 and stretched the limit out.
 */
export function skipForBackoff(trigger: PollTrigger, backoff: BackoffState | null, now: number): boolean {
  return trigger !== 'manual' && backoff !== null && now < backoff.until;
}
