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
import { mayReadHere } from './may-read';
import { extensionConnected, removeMessageListenerQuietly, sendOrReject, sendQuietly } from './quiet-runtime';
import { readSessionToken, SUNO_BILLING_URL } from '../suno';
import { mayStartPageReader, pageReadListener, type PageReaderStatus } from '../page-readers';
import { claimPageCopy, COPY_LABEL } from './page-copy';
import { createSunoReader, worthRetrying } from './suno-reader';

// Build define (build.mjs): true only in self-test builds.
declare const __DIAGNOSTICS__: boolean;

// Under 5 min so the Mac app's per-provider freshness window stays satisfied.
const POLL_INTERVAL_MS = 4 * 60 * 1000;
const MIN_GAP_MS = 60 * 1000;
// A stale cookie 401s until Clerk mints a new one shortly after page load.
const RETRY_DELAYS_MS = [5_000, 20_000];

// Top frame of suno.com only (see mayStartPageReader).
if (mayStartPageReader(window, 'suno.com')) {
  // Declared before the copy check below, which can retire this copy at once
  // (an older copy that started late), so stopping never meets them unset.
  let timerId: number | undefined;
  let onVisible: (() => void) | undefined;
  let stopWatching: (() => void) | undefined;
  let onRuntimeMessage: ((message: unknown) => undefined) | undefined;
  let stopped = false;
  /** Stops everything this copy runs; quiet, even when its extension is gone. */
  function stop(): void {
    stopped = true;
    if (timerId !== undefined) window.clearInterval(timerId);
    if (onVisible) document.removeEventListener('visibilitychange', onVisible);
    stopWatching?.();
    if (onRuntimeMessage) removeMessageListenerQuietly(onRuntimeMessage);
  }

  // Newest copy wins (page-copy.ts): this copy takes the page over from any
  // older one that hears of it (cut off by an update, or a copy in another
  // world), which stops its timer and goes quiet. A copy from released 1.1.5
  // doesn't listen: it keeps its own 4-minute poll until the tab reloads, so
  // until then billing can be fetched by both.
  const copy = claimPageCopy(document, COPY_LABEL.suno);
  const status = (s: PageReaderStatus['status']) => {
    if (!__DIAGNOSTICS__) return;
    const message: ExtensionMessage = { kind: 'PAGE_READER_STATUS', site: 'suno', copy: copy.token, status: s };
    void sendQuietly(message);
  };
  copy.onRetire(() => {
    stop();
    status('retired');
  });
  /** False once a newer copy runs the page, or (stopping quietly) once this copy's extension is gone. */
  const stillCurrent = (): boolean => {
    if (!stopped && !extensionConnected()) stop();
    return !stopped && copy.isCurrent();
  };

  if (!stopped) {
    const reader = createSunoReader({
      hasConsent: mayReadHere,
      readToken: () => readSessionToken(document.cookie),
      fetchBilling: (token, signal) => fetch(SUNO_BILLING_URL, { headers: { Authorization: `Bearer ${token}` }, signal }),
      sendBilling: (billing) => {
        const message: ExtensionMessage = { kind: 'SUNO_BILLING', billing };
        return sendOrReject(message);
      },
      mayRead: stillCurrent,
    });
    const fetchAndSend = reader.fetchAndSend;

    const startWithRetries = (attempt: number): void => {
      void fetchAndSend().then((result) => {
        const delay = RETRY_DELAYS_MS[attempt];
        if (result && worthRetrying(result.read) && delay !== undefined) {
          window.setTimeout(() => startWithRetries(attempt + 1), delay);
        }
      });
    };

    // Timer and listeners exist before the first read, which checks the copy.
    // Refresh right after a Create (studio-api …/api/generate…).
    // Song requests moved to suno.com/a/api/generate/v2-web/ (seen live 2026-12-23);
    // the studio-api host stays for older builds. Not /a/api/video/generate (status polls).
    stopWatching = watchActivity(/(studio-api[^/]*|suno\.com\/a)\/api\/generate\//, () => void fetchAndSend());
    timerId = window.setInterval(() => void fetchAndSend(), POLL_INTERVAL_MS);
    // Coming back to a long-idle tab: refresh promptly (rate-limited).
    onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - reader.lastRunAt() > MIN_GAP_MS) {
        void fetchAndSend();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    // Refresh in the popup: read now instead of waiting for the timer, which
    // the browser throttles in background tabs. The answer (how it went,
    // status words only) goes back as its own PAGE_READ_DONE message; a
    // retired copy stays quiet, and only the current copy answers a ping.
    onRuntimeMessage = pageReadListener(
      'suno',
      fetchAndSend,
      (answer) => {
        const message: ExtensionMessage = answer;
        return sendOrReject(message);
      },
      stillCurrent,
    );
    browser.runtime.onMessage.addListener(onRuntimeMessage);

    status(copy.tookOver ? 'took over' : 'started');
    startWithRetries(0);

    // Stop for good only when the page is really going away. A page put in
    // the back/forward cache (persisted) keeps its timer, which resumes on
    // return; clearing it there stopped refreshes in that tab for good.
    window.addEventListener('pagehide', (event: PageTransitionEvent) => {
      if (!event.persisted) stop();
    });
  }
}
