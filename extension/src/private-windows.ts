/**
 * Private windows are never read. The cookie readers already skip private
 * tabs when they pick one to read through (orderSiteTabs in tab-fetch.ts);
 * this is the same rule for what content scripts send in: a message from a
 * private tab is dropped before anything is stored, traced, logged, read or
 * synced to the Mac. Content scripts also stop themselves (content/may-read.ts),
 * so this boundary is the backstop for a browser where they can't tell.
 *
 * Pure, so it runs under node tests.
 */

/** Messages that only content scripts send, from a site's tab. */
export const CONTENT_SCRIPT_MESSAGES: ReadonlySet<string> = new Set([
  'GEMINI_USAGE',
  'SUNO_BILLING',
  'ELEVENLABS_TOKEN',
  'LEONARDO_TOKEN',
  'CHATGPT_MESSAGE',
  'SITE_OPENED',
  'SITE_ACTIVITY',
  'PAGE_READ_DONE',
  'PAGE_READER_PONG',
  'PAGE_READER_STATUS',
]);

export interface MessageSenderLike {
  tab?: { incognito?: boolean };
}

/** True when the sender is a tab in a private window. */
export function isPrivateSender(sender: MessageSenderLike | undefined): boolean {
  return sender?.tab?.incognito === true;
}

/** A content-script message from a private window: drop it, unseen. */
export function dropPrivateMessage(kind: string, sender: MessageSenderLike | undefined): boolean {
  return isPrivateSender(sender) && CONTENT_SCRIPT_MESSAGES.has(kind);
}
