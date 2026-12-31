/**
 * Whether a content script may read here: consent given, and not a private
 * window. Fails closed: when it can't be told, the tab counts as private.
 *
 * `extension.inIncognitoContext` says so directly where the browser sets it
 * in content scripts (Chrome and Edge). Where it is missing, the background
 * is asked once: it answers from `sender.tab.incognito`, and it drops every
 * message from a private tab (private-windows.ts), so a private tab gets no
 * "not private" answer. No answer (an orphaned copy whose extension is gone,
 * or a background that doesn't reply in time) means private, so nothing
 * reads; only a real answer is kept for the page's life, so a background
 * that was slow once is asked again next time. A normal window waits at most
 * one message round-trip, once.
 */

import browser from 'webextension-polyfill';
import { hasConsent } from '../storage';
import { withTimeout } from '../timeout';
import type { ExtensionMessage } from '../messages';

/** How long the background has to say whether this tab is private. */
export const PRIVACY_ASK_TIMEOUT_MS = 5_000;

/** The background's answer: only this exact shape means "not private". */
export function isNotPrivateAnswer(reply: unknown): boolean {
  const r = reply as { kind?: unknown; private?: unknown } | null | undefined;
  return r?.kind === 'TAB_PRIVACY' && r.private === false;
}

/**
 * The private-window check, built from its parts so it can be tested:
 * `flag` is the browser's own answer (undefined when it has none), `ask`
 * sends the question to the background.
 */
export function createPrivacyCheck(
  flag: () => boolean | undefined,
  ask: () => Promise<unknown>,
  timeoutMs: number = PRIVACY_ASK_TIMEOUT_MS,
): () => Promise<boolean> {
  let known: Promise<boolean> | null = null;
  return () => {
    if (known) return known;
    let own: boolean | undefined;
    try {
      own = flag();
    } catch {
      own = undefined;
    }
    if (typeof own === 'boolean') {
      known = Promise.resolve(own);
      return known;
    }
    const asking = withTimeout('tab privacy', timeoutMs, ask).then(
      (reply) => {
        const isPrivate = !isNotPrivateAnswer(reply);
        // A clear answer is kept; anything else is asked again next time.
        if (reply !== undefined) known = Promise.resolve(isPrivate);
        return isPrivate;
      },
      () => true,
    );
    return asking;
  };
}

export const privateWindow = createPrivacyCheck(
  () => (browser as { extension?: { inIncognitoContext?: boolean } }).extension?.inIncognitoContext,
  () => {
    const message: ExtensionMessage = { kind: 'TAB_PRIVACY_ASK' };
    return browser.runtime.sendMessage(message);
  },
);

/** Consent given and not a private window. Never rejects (an orphaned copy gets false). */
export async function mayReadHere(): Promise<boolean> {
  if (await privateWindow()) return false;
  return hasConsent().catch(() => false);
}
