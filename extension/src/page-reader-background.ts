/**
 * The background's side of the page readers (Gemini, Suno), shared by
 * Refresh, the self-test, install/update and the stale check:
 *   - one set of pending "read now" asks, so any PAGE_READ_DONE settles them;
 *   - Safari only: the per-tab repair a "read now" falls back on when a tab
 *     doesn't answer (reattach.ts), one injection per tab at a time;
 *   - Safari only: after install/update, and on the existing one-minute
 *     heartbeat when a reading has gone stale, a "read now" that repairs any
 *     silent tab. Nothing is injected without that probe.
 *
 * Chrome and Edge get the waiters only: they lack the `scripting` permission,
 * and SAFARI_BUILD is a build define, so the rest is dropped from their bundle.
 */

import browser from 'webextension-polyfill';
import {
  askPageReadersToReadNow,
  createPageReadWaiters,
  PAGE_READER_TAB_PATTERNS,
  type PageReaderHeal,
  type PageReaderPattern,
  type PageReadSummary,
} from './page-readers';
import { describeInject, hasAccess, injectInto, oneInjectionPerTab, type ReattachApi } from './reattach';
import { getGeminiConsumerSnapshot, getSunoSnapshot } from './storage';
import { SAFARI_BUILD } from './site-access';

export const pageReadWaiters = createPageReadWaiters();

function reattachApi(): ReattachApi {
  return {
    permissions: browser.permissions,
    scripting: browser.scripting as unknown as ReattachApi['scripting'],
  };
}

/** Builds the repair from an API; exported for tests. */
export function makeHeal(api: ReattachApi): PageReaderHeal {
  const inject = oneInjectionPerTab((pattern, tabId) => injectInto(api, pattern, tabId));
  return async (pattern, tabId) => {
    if (!(await hasAccess(api, pattern))) return { attached: 'none', detail: 'no access' };
    const report = await inject(pattern, tabId);
    const inCount = report.scripts.filter((s) => s.error === undefined).length;
    return { attached: report.ok ? 'all' : inCount > 0 ? 'some' : 'none', detail: describeInject(report) };
  };
}

let heal: PageReaderHeal | null = null;

/** Safari: the repair for a tab that didn't answer. Undefined elsewhere (no `scripting`). */
export function pageReaderHeal(): PageReaderHeal | undefined {
  if (!SAFARI_BUILD) return undefined;
  heal ??= makeHeal(reattachApi());
  return heal;
}

// ── After install / update ──────────────────────────────────────────────────

export const INSTALL_PROBE_TRIES = 3;
export const INSTALL_PROBE_RETRY_MS = 10_000;

/**
 * Worth another try soon: a query that threw or found no tab. Right after
 * the extension loads Safari's tabs.query returned nothing for a tab it
 * found a minute later (seen live, 2026-12-21).
 */
export function probeFoundNoTabs(summary: PageReadSummary): boolean {
  return summary.queries.every((q) => q.error !== undefined || q.found === 0);
}

/**
 * Asks, and asks again (up to `tries`, `delayMs` apart) while no tab was
 * found. Bounded: about 20 s at most with the defaults, after which the
 * background is free to unload. A user with no Gemini or Suno tab open costs
 * two more cheap queries. Each round goes to `onRound` for the log.
 */
export async function askWithRetries(
  ask: () => Promise<PageReadSummary>,
  onRound: (summary: PageReadSummary, attempt: number) => void,
  { tries = INSTALL_PROBE_TRIES, delayMs = INSTALL_PROBE_RETRY_MS, sleep = defaultSleep } = {},
): Promise<PageReadSummary | null> {
  let last: PageReadSummary | null = null;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    last = await ask();
    onRound(last, attempt);
    if (!probeFoundNoTabs(last) || attempt === tries) break;
    await sleep(delayMs);
  }
  return last;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Safari, after install or update: every open page-reader tab is asked to
 * read now, and one that doesn't answer (its copy is cut off, or was never
 * there) gets the scripts injected and is asked again.
 */
export function probeAfterInstall(onRound: (summary: PageReadSummary, attempt: number) => void): Promise<PageReadSummary | null> {
  const repair = pageReaderHeal();
  if (!repair) return Promise.resolve(null);
  return askWithRetries(
    () => askPageReadersToReadNow(browser.tabs, pageReadWaiters, { patterns: PAGE_READER_TAB_PATTERNS, heal: repair }),
    onRound,
  );
}

// ── Stale check ─────────────────────────────────────────────────────────────

/**
 * A reading older than this, with the site's tab open, means the tab's
 * script isn't delivering (cut off, or its timer throttled): Gemini reads
 * every 5 min and Suno every 4 while their tab is open.
 */
export const STALE_AFTER_MS = 12 * 60_000;

/** Whether to ask a site's open tab to read now. Pure; unit-tested. */
export function staleCheckDue(now: number, capturedAt: number | null, lastTryAt: number | null, staleMs = STALE_AFTER_MS): boolean {
  const stale = capturedAt === null || now - capturedAt > staleMs;
  // At most one try per stale period, so a signed-out tab isn't asked every minute.
  const tried = lastTryAt !== null && now >= lastTryAt && now - lastTryAt < staleMs;
  return stale && !tried;
}

const STALE_SITES: readonly { pattern: PageReaderPattern; snapshot: () => Promise<{ capturedAt: number } | null> }[] = [
  { pattern: 'https://gemini.google.com/*', snapshot: getGeminiConsumerSnapshot },
  { pattern: 'https://suno.com/*', snapshot: getSunoSnapshot },
];

const LAST_TRY_KEY = 'tokenomicsPageReaderStaleTry';

interface SessionLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/**
 * Safari, on the heartbeat (caller checks consent): for each page reader
 * whose reading is stale with its tab open, ask that tab to read now,
 * repairing it if it doesn't answer. Cheap when nothing is stale: a few
 * storage reads. Without storage.session (to remember tries) it does nothing.
 */
export async function checkStalePageReaders(now: number = Date.now()): Promise<{ pattern: PageReaderPattern; reads: PageReadSummary }[]> {
  const session = (browser.storage as unknown as { session?: SessionLike }).session;
  const repair = pageReaderHeal();
  if (!repair || !session) return [];
  const tries = ((await session.get(LAST_TRY_KEY))[LAST_TRY_KEY] ?? {}) as Record<string, number>;
  const done: { pattern: PageReaderPattern; reads: PageReadSummary }[] = [];
  for (const { pattern, snapshot } of STALE_SITES) {
    const capturedAt = (await snapshot())?.capturedAt ?? null;
    if (!staleCheckDue(now, capturedAt, tries[pattern] ?? null)) continue;
    const open = (await browser.tabs.query({ url: pattern })).filter((t) => !t.incognito);
    if (open.length === 0) continue;
    tries[pattern] = now;
    await session.set({ [LAST_TRY_KEY]: tries });
    done.push({ pattern, reads: await askPageReadersToReadNow(browser.tabs, pageReadWaiters, { patterns: [pattern], heal: repair }) });
  }
  return done;
}
