/**
 * Private windows are never read. The cookie readers already skip private
 * tabs when they pick one to read through (orderSiteTabs in tab-fetch.ts);
 * this is the same rule for everything a tab sends in: any message from a
 * tab in a private window is dropped before anything is stored, traced,
 * logged, read, answered or synced to the Mac, whatever its kind (so a kind
 * added later can't slip through). Content scripts also stop themselves
 * (content/may-read.ts), and a private tab's "am I private?" question is
 * dropped like the rest: it gets only `{ kind: 'ACK' }`, never the
 * `TAB_PRIVACY` answer, which they read as private.
 *
 * The extension's own pages (options, popup, self-test) are not sites and
 * may open in a private window; they keep working.
 *
 * Pure, so it runs under node tests.
 */

export interface MessageSenderLike {
  tab?: { incognito?: boolean };
  url?: string;
}

/** True when the sender is a tab in a private window. */
export function isPrivateSender(sender: MessageSenderLike | undefined): boolean {
  return sender?.tab?.incognito === true;
}

/** A message from a private tab that isn't one of our own pages: drop it, unseen. */
export function dropPrivateMessage(sender: MessageSenderLike | undefined, ownOrigin: string): boolean {
  if (!isPrivateSender(sender)) return false;
  return !(ownOrigin !== '' && sender?.url?.startsWith(ownOrigin) === true);
}
