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
import { pickBilling, readSessionToken } from '../suno';
import {
  isPageReadRequest,
  relayToBackground,
  type PageReadDone,
  type PageReadResult,
  type RelayReport,
} from '../page-readers';

const BILLING_URL = 'https://studio-api.prod.suno.com/api/billing/info/';
// Under 5 min so the Mac app's per-provider freshness window stays satisfied.
const POLL_INTERVAL_MS = 4 * 60 * 1000;
const MIN_GAP_MS = 60 * 1000;
// A stale cookie 401s until Clerk mints a new one shortly after page load.
const RETRY_DELAYS_MS = [5_000, 20_000];

const GUARD_KEY = '__tokenomics_suno_active__';

/** How one read ended (status words only), for "read now" to report back. */
interface SunoRead extends RelayReport {
  consent: boolean;
  read: PageReadResult;
}

/** No/expired token: worth trying again soon. */
function worthRetrying(read: PageReadResult): boolean {
  return read === 'no-token' || read === 'http-401' || read === 'http-403';
}

const w = window as unknown as Record<string, unknown>;
if (!w[GUARD_KEY]) {
  w[GUARD_KEY] = true;

  let lastRunAt = 0;
  // Shared by overlapping callers, so a Refresh that lands mid-read waits for
  // that read instead of answering before it has reached the background.
  let running: Promise<SunoRead> | null = null;

  function fetchAndSend(): Promise<SunoRead> {
    running ??= readAndSend().finally(() => {
      running = null;
    });
    return running;
  }

  /** Never rejects: every ending is a status (see worthRetrying). */
  async function readAndSend(): Promise<SunoRead> {
    const skipped = { relay: 'skipped' } as const;
    try {
      if (!(await hasConsent())) return { consent: false, read: 'no-consent', ...skipped };
      // Signed out (or Clerk hasn't set the cookie yet): stay silent.
      const token = readSessionToken(document.cookie);
      if (!token) return { consent: true, read: 'no-token', ...skipped };

      lastRunAt = Date.now();
      let res: Response;
      try {
        res = await fetch(BILLING_URL, { headers: { Authorization: `Bearer ${token}` } });
      } catch {
        return { consent: true, read: 'network-error', ...skipped };
      }
      if (!res.ok) return { consent: true, read: `http-${res.status}`, ...skipped };

      const message: ExtensionMessage = {
        kind: 'SUNO_BILLING',
        billing: pickBilling(await res.json()),
      };
      // A failure (background asleep) waits for the next tick.
      const relay = await relayToBackground(() => browser.runtime.sendMessage(message));
      return { consent: true, read: 'ok', ...relay };
    } catch {
      // Silent observer: never surface errors to the page.
      return { consent: true, read: 'script-error', ...skipped };
    }
  }

  function startWithRetries(attempt: number): void {
    void fetchAndSend().then(({ read }) => {
      const delay = RETRY_DELAYS_MS[attempt];
      if (worthRetrying(read) && delay !== undefined) window.setTimeout(() => startWithRetries(attempt + 1), delay);
    });
  }

  startWithRetries(0);
  // Refresh right after a Create (studio-api …/api/generate…).
  watchActivity(/studio-api[^/]*\/api\/generate/, () => void fetchAndSend());
  const timerId = window.setInterval(() => void fetchAndSend(), POLL_INTERVAL_MS);

  // Coming back to a long-idle tab: refresh promptly (rate-limited).
  const onVisible = () => {
    if (document.visibilityState === 'visible' && Date.now() - lastRunAt > MIN_GAP_MS) {
      void fetchAndSend();
    }
  };
  document.addEventListener('visibilitychange', onVisible);

  // Refresh in the popup: read now instead of waiting for the timer, which the
  // browser throttles in background tabs. fetchAndSend checks consent, and
  // answers once the reading has reached the background, with how it went.
  browser.runtime.onMessage.addListener((message: unknown) => {
    if (!isPageReadRequest(message)) return undefined;
    return fetchAndSend().then((r): PageReadDone => ({ kind: 'PAGE_READ_DONE', outcome: { site: 'suno', ...r } }));
  });

  // Stop for good only when the page is really going away. A page put in the
  // back/forward cache (persisted) keeps its timer, which resumes on return;
  // clearing it there stopped refreshes in that tab for good.
  window.addEventListener('pagehide', (event: PageTransitionEvent) => {
    if (event.persisted) return;
    window.clearInterval(timerId);
    document.removeEventListener('visibilitychange', onVisible);
  });
}
