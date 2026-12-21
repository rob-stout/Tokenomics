/**
 * ISOLATED-world content script for Suno usage (no MAIN-world script needed).
 *
 * suno.com has no `window.Clerk`, but Clerk stores its ~60 s session JWT in the
 * non-httpOnly `__session` cookie and refreshes it while a suno.com tab is
 * open. This script reads that cookie, uses it as the Bearer for ONE billing
 * request, and sends only the whitelisted numbers (pickBilling) to the service
 * worker. The token is never posted, stored, or logged.
 *
 * Why a content script and not the service worker: the SW has no cookie access
 * without the broad `cookies` permission, and the JWT is only fresh while a
 * suno.com tab keeps refreshing it anyway.
 *
 * CORS: a Chrome content-script fetch carries the PAGE's Origin
 * (https://suno.com), the same origin studio-api already allows for the page's
 * own calls, so no extra host permission is needed. Nothing is fetched until
 * the user has agreed on the consent screen.
 */

import browser from 'webextension-polyfill';
import { watchActivity } from './after-activity';
import type { ExtensionMessage } from '../messages';
import { hasConsent } from '../storage';
import { readSessionToken } from '../suno';
import { claimPageReaderGuard, isCurrentCopy, mayStartPageReader, newCopyId, pageReadListener } from '../page-readers';
import { claimSharedRead, createSunoReader, worthRetrying } from './suno-reader';

// Build define (build.mjs): true only in self-test builds.
declare const __DIAGNOSTICS__: boolean;

const BILLING_URL = 'https://studio-api.prod.suno.com/api/billing/info/';
// Under 5 min so the Mac app's per-provider freshness window stays satisfied.
const POLL_INTERVAL_MS = 4 * 60 * 1000;
const MIN_GAP_MS = 60 * 1000;
// A stale cookie 401s until Clerk mints a new one shortly after page load.
const RETRY_DELAYS_MS = [5_000, 20_000];
// Another copy's claim on the reads lapses after a missed poll (claimSharedRead).
const CLAIM_HOLD_MS = POLL_INTERVAL_MS + 60_000;
const CLAIM_ATTRIBUTE = 'data-tokenomics-suno-reader';

// One live copy per page (per world). The guard holds this copy's liveness
// check, so a copy cut off by an update doesn't block its replacement.
const GUARD_KEY = '__tokenomics_suno_active__';
const w = window as unknown as Record<string, unknown>;
const alive = (): boolean => {
  try {
    return Boolean(browser.runtime?.id);
  } catch {
    return false;
  }
};

// Top frame of suno.com only (see mayStartPageReader).
if (mayStartPageReader(window, 'suno.com') && claimPageReaderGuard(w, GUARD_KEY, alive)) {
  const copy = newCopyId();
  let stopped = false;

  /**
   * This copy reads only while it is the page's current, connected copy, and
   * no other live copy (another world) owns the reads.
   */
  function mayRead(): boolean {
    if (stopped) return false;
    if (!isCurrentCopy(w, GUARD_KEY, alive)) {
      stop();
      return false;
    }
    const root = document.documentElement;
    const claim = claimSharedRead(root.getAttribute(CLAIM_ATTRIBUTE), copy, Date.now(), CLAIM_HOLD_MS);
    if (claim === null) return false;
    root.setAttribute(CLAIM_ATTRIBUTE, claim);
    return true;
  }

  const reader = createSunoReader({
    hasConsent,
    readToken: () => readSessionToken(document.cookie),
    fetchBilling: (token, signal) => fetch(BILLING_URL, { headers: { Authorization: `Bearer ${token}` }, signal }),
    sendBilling: (billing) => {
      const message: ExtensionMessage = { kind: 'SUNO_BILLING', billing };
      return browser.runtime.sendMessage(message);
    },
    mayRead,
  });
  const fetchAndSend = reader.fetchAndSend;

  function startWithRetries(attempt: number): void {
    void fetchAndSend().then((result) => {
      const delay = RETRY_DELAYS_MS[attempt];
      if (result && worthRetrying(result.read) && delay !== undefined) {
        window.setTimeout(() => startWithRetries(attempt + 1), delay);
      }
    });
  }

  // The newest copy takes the reads over: after an update the previous
  // owner is cut off and would otherwise keep its claim for up to
  // CLAIM_HOLD_MS; if two live copies start, the later one reads.
  document.documentElement.setAttribute(CLAIM_ATTRIBUTE, `${copy}:${Date.now()}`);
  startWithRetries(0);
  // Refresh right after a Create (studio-api …/api/generate…).
  watchActivity(/studio-api[^/]*\/api\/generate/, () => void fetchAndSend());
  const timerId = window.setInterval(() => void fetchAndSend(), POLL_INTERVAL_MS);

  // Coming back to a long-idle tab: refresh promptly (rate-limited).
  const onVisible = () => {
    if (document.visibilityState === 'visible' && Date.now() - reader.lastRunAt() > MIN_GAP_MS) {
      void fetchAndSend();
    }
  };
  document.addEventListener('visibilitychange', onVisible);

  function stop(): void {
    stopped = true;
    window.clearInterval(timerId);
    document.removeEventListener('visibilitychange', onVisible);
  }

  // Refresh in the popup: read now instead of waiting for the timer, which the
  // browser throttles in background tabs. The answer (how it went, status
  // words only) goes back as its own PAGE_READ_DONE message; a copy that
  // doesn't own the reads stays quiet and the owner answers.
  browser.runtime.onMessage.addListener(
    pageReadListener('suno', fetchAndSend, (done) => {
      const message: ExtensionMessage = done;
      return browser.runtime.sendMessage(message);
    }),
  );

  if (__DIAGNOSTICS__) {
    const started: ExtensionMessage = { kind: 'PAGE_READER_STARTED', site: 'suno', copy };
    void browser.runtime.sendMessage(started).catch(() => undefined);
  }

  // Stop for good only when the page is really going away. A page put in the
  // back/forward cache (persisted) keeps its timer, which resumes on return;
  // clearing it there stopped refreshes in that tab for good.
  window.addEventListener('pagehide', (event: PageTransitionEvent) => {
    if (!event.persisted) stop();
  });
}
