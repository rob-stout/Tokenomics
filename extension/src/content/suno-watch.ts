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
import { mayStartPageReader, pageReadListener, type PageReaderStatus } from '../page-readers';
import { claimPageCopy } from './page-copy';
import { createSunoReader, worthRetrying } from './suno-reader';

// Build define (build.mjs): true only in self-test builds.
declare const __DIAGNOSTICS__: boolean;

const BILLING_URL = 'https://studio-api.prod.suno.com/api/billing/info/';
// Under 5 min so the Mac app's per-provider freshness window stays satisfied.
const POLL_INTERVAL_MS = 4 * 60 * 1000;
const MIN_GAP_MS = 60 * 1000;
// A stale cookie 401s until Clerk mints a new one shortly after page load.
const RETRY_DELAYS_MS = [5_000, 20_000];

// Top frame of suno.com only (see mayStartPageReader).
if (mayStartPageReader(window, 'suno.com')) {
  // Newest copy wins (page-copy.ts): this copy takes the page over from any
  // older one (cut off by an update, or a duplicate in another world), which
  // stops its timer and goes quiet when it sees the newer claim, so billing
  // is never fetched twice.
  const copy = claimPageCopy(document, 'data-tokenomics-suno');
  const status = (s: PageReaderStatus['status']) => {
    if (!__DIAGNOSTICS__) return;
    const message: ExtensionMessage = { kind: 'PAGE_READER_STATUS', site: 'suno', copy: copy.token, status: s };
    void browser.runtime.sendMessage(message).catch(() => undefined);
  };
  let stopped = false;

  function mayRead(): boolean {
    if (stopped) return false;
    if (!copy.isCurrent()) {
      stop();
      status('retired');
      return false;
    }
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
  // words only) goes back as its own PAGE_READ_DONE message; a retired copy
  // stays quiet and the current one answers.
  browser.runtime.onMessage.addListener(
    pageReadListener('suno', fetchAndSend, (done) => {
      const message: ExtensionMessage = done;
      return browser.runtime.sendMessage(message);
    }),
  );

  status(copy.tookOver ? 'took over' : 'started');

  // Stop for good only when the page is really going away. A page put in the
  // back/forward cache (persisted) keeps its timer, which resumes on return;
  // clearing it there stopped refreshes in that tab for good.
  window.addEventListener('pagehide', (event: PageTransitionEvent) => {
    if (!event.persisted) stop();
  });
}
