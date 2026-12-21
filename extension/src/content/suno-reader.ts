/**
 * suno-watch.ts's read, with the browser passed in so it runs under node
 * tests: consent, the page's session cookie, ONE billing request, then the
 * whitelisted numbers (pickBilling) to the background. The token is never
 * posted, stored or logged.
 *
 * Every step is bounded. Overlapping callers share one read (`running`), so
 * a step that never settled used to hold every later read (timer,
 * visibility, Refresh) for as long as the tab stayed open.
 */

import { TimeoutError, withTimeout } from '../timeout';
import { pickBilling, type SunoBilling } from '../suno';
import {
  relayToBackground,
  SITE_FETCH_TIMEOUT_MS,
  type PageReadResult,
  type RelayReport,
} from '../page-readers';

/** How one read ended (status words only), for "read now" to report back. */
export interface SunoRead extends RelayReport {
  consent: boolean;
  read: PageReadResult;
}

/** The parts of a fetch Response this uses. */
export interface BillingResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface SunoReaderDeps {
  hasConsent: () => Promise<boolean>;
  /** The Clerk session JWT from the page's cookie, or null. */
  readToken: () => string | null;
  fetchBilling: (token: string, signal: AbortSignal) => Promise<BillingResponse>;
  sendBilling: (billing: SunoBilling) => Promise<unknown>;
  fetchTimeoutMs?: number;
  relayTimeoutMs?: number;
  /**
   * Whether this copy may read now. False when it was superseded or cut off,
   * or another live copy in the page owns the reads (claimSharedRead): it
   * then stays quiet, and the owner reads and answers.
   */
  mayRead?: () => boolean;
}

/**
 * The cross-copy claim on Suno's reads. Two live copies of suno-watch can sit
 * in one tab in different worlds (Safari), where they share the page's DOM
 * but not `window`, so the claim is a DOM attribute: `<copy>:<time>`. The
 * owner renews it on every read; another copy takes over only once the
 * owner has been silent for `holdMs` (a cut-off owner stops renewing).
 * Returns the new attribute value, or null when another copy holds it.
 */
export function claimSharedRead(current: string | null, copy: string, now: number, holdMs: number): string | null {
  const [owner, at] = (current ?? '').split(':');
  const since = Number(at);
  const held = owner !== undefined && owner !== '' && owner !== copy && Number.isFinite(since) && now >= since && now - since < holdMs;
  return held ? null : `${copy}:${now}`;
}

/** No/expired token: worth trying again soon. */
export function worthRetrying(read: PageReadResult): boolean {
  return read === 'no-token' || read === 'http-401' || read === 'http-403';
}

/** A response, or why there is none: `network-error` / `timeout`. */
type Fetched = { billing: SunoBilling } | { read: PageReadResult };

export interface SunoReader {
  /**
   * Reads once, or joins the read already running. Never rejects. Null when
   * this copy may not read (see SunoReaderDeps.mayRead): nothing was done.
   */
  fetchAndSend(): Promise<SunoRead | null>;
  /** When the last request went out (0: never), for the visibility rate limit. */
  lastRunAt(): number;
}

export function createSunoReader(deps: SunoReaderDeps): SunoReader {
  let lastRunAt = 0;
  // Shared by overlapping callers, so a Refresh that lands mid-read waits for
  // that read instead of answering before it has reached the background.
  let running: Promise<SunoRead | null> | null = null;

  async function fetchBilling(token: string): Promise<Fetched> {
    try {
      return await withTimeout('suno billing', deps.fetchTimeoutMs ?? SITE_FETCH_TIMEOUT_MS, async (signal) => {
        let res: BillingResponse;
        try {
          res = await deps.fetchBilling(token, signal);
        } catch (err) {
          if (signal.aborted) throw err;
          return { read: 'network-error' };
        }
        if (!res.ok) return { read: `http-${res.status}` };
        return { billing: pickBilling(await res.json()) };
      });
    } catch (err) {
      if (err instanceof TimeoutError) return { read: 'timeout' };
      throw err;
    }
  }

  async function readAndSend(): Promise<SunoRead | null> {
    if (deps.mayRead && !deps.mayRead()) return null;
    const skipped = { relay: 'skipped' } as const;
    if (!(await deps.hasConsent().catch(() => false))) return { consent: false, read: 'no-consent', ...skipped };
    try {
      // Signed out (or Clerk hasn't set the cookie yet): stay silent.
      const token = deps.readToken();
      if (!token) return { consent: true, read: 'no-token', ...skipped };
      lastRunAt = Date.now();
      const fetched = await fetchBilling(token);
      if ('read' in fetched) return { consent: true, read: fetched.read, ...skipped };
      // A failure (background asleep) waits for the next tick.
      const relay = await relayToBackground(() => deps.sendBilling(fetched.billing), deps.relayTimeoutMs);
      return { consent: true, read: 'ok', ...relay };
    } catch {
      // Silent observer: never surface errors to the page.
      return { consent: true, read: 'script-error', ...skipped };
    }
  }

  return {
    fetchAndSend() {
      running ??= readAndSend().finally(() => {
        running = null;
      });
      return running;
    },
    lastRunAt: () => lastRunAt,
  };
}
