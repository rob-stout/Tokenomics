/**
 * Safari build only: tell the background when the user opens a cookie site
 * or comes back to its tab, so it can read now. In Safari the background can
 * only read these sites through an open tab (site-transport.ts), so "the tab
 * is here and visible" is the moment a reading can be had. Sends only the
 * provider id; nothing from the page.
 */

/** At most one "come back" read per tab per minute; tab switching is frequent. */
export const SITE_OPENED_MIN_GAP_MS = 60_000;

export function watchSiteOpened(send: () => void, now: () => number = Date.now): void {
  let last = -Infinity;
  const fire = () => {
    if (now() - last < SITE_OPENED_MIN_GAP_MS) return;
    last = now();
    send();
  };
  // Loaded (even in a background tab): read once the page is complete, when
  // Safari will run the reader's script in it.
  if (document.readyState === 'complete') fire();
  else window.addEventListener('load', fire, { once: true });
  // Came back to the tab.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') fire();
  });
}
