/**
 * Newest copy wins: which copy of a page-reader script in a page is the one
 * that runs.
 *
 * Copies pile up: an extension update or reload cuts the old content script
 * off without removing it, the background then injects a fresh copy into a
 * tab that stopped answering (reattach.ts), and Safari may put that copy in
 * the same world as the old one or in another. Seen live in Safari 27.2: a
 * cut-off copy still reports `browser.runtime.id`, so "is the old copy
 * alive?" can't be answered from inside the page.
 *
 * So every copy, when it starts, claims the page with its own random token
 * in an attribute on <html> (the one place every world and every extension
 * load can see), and checks before each read, relay or answer that the
 * token is still its own. A copy that finds another token there retires.
 * A healthy page never gets a second copy (nothing is injected into a tab
 * that answers), so the copy from page load keeps it.
 *
 * Pure: no browser APIs (the document is passed in), so it can be bundled
 * into MAIN-world scripts and tested. The token is page-visible and carries
 * nothing but randomness.
 */

export interface AttributeRoot {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

export interface PageCopy {
  readonly token: string;
  /** True when another copy held the page before this one claimed it. */
  readonly tookOver: boolean;
  /** Whether this copy still holds the page. False for good once lost. */
  isCurrent(): boolean;
}

export function newCopyToken(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Claims the page for this copy. Without <html> yet (a script that runs
 * before the document element exists) the claim is made at the first check
 * instead: nothing can have claimed it earlier.
 */
export function claimPageCopy(
  doc: { documentElement: AttributeRoot | null },
  attribute: string,
  token: string = newCopyToken(),
): PageCopy {
  let claimed = false;
  let lost = false;
  let tookOver = false;
  const claim = (): void => {
    const root = doc.documentElement;
    if (!root) return;
    tookOver = root.getAttribute(attribute) !== null;
    root.setAttribute(attribute, token);
    claimed = true;
  };
  claim();
  return {
    token,
    get tookOver() {
      return tookOver;
    },
    isCurrent() {
      if (lost) return false;
      const root = doc.documentElement;
      if (!root) return true;
      if (!claimed) {
        claim();
        return true;
      }
      lost = root.getAttribute(attribute) !== token;
      return !lost;
    },
  };
}
