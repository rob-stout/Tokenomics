/**
 * The background's side of the page readers (Gemini, Suno), shared by
 * Refresh, the self-test, install/update and the stale check:
 *   - one set of pending "read now" asks, so any PAGE_READ_DONE settles them;
 *   - Safari only: the per-tab repair a "read now" falls back on when a tab
 *     doesn't answer (reattach.ts), one injection per tab at a time;
 *   - Safari only: after install/update (repeated on the existing one-minute
 *     heartbeat for 10 minutes until a tab is found), and on the heartbeat
 *     when a reading has gone stale, a "read now" that repairs any silent
 *     tab. Nothing is injected without that probe.
 *
 * Chrome and Edge get the waiters only: they lack the `scripting` permission,
 * and SAFARI_BUILD is a build define, so the rest is dropped from their bundle.
 */

import browser from 'webextension-polyfill';
import {
  askPageReadersToReadNow,
  createPageReadWaiters,
  findSiteTabs,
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

/**
 * How long after an install or update the open tabs keep being looked for.
 * Right after the extension loads, Safari's tabs.query returned nothing for
 * a tab it found a minute later (seen live, 2026-12-21, three tries in 20 s
 * all empty), so the probe rides on the one-minute heartbeat for a while.
 */
export const INSTALL_PROBE_WINDOW_MS = 10 * 60_000;
const INSTALL_PROBE_KEY = 'tokenomicsInstallProbeUntil';

/** Worth asking again: every site's query threw or found no tab. */
export function probeFoundNoTabs(summary: PageReadSummary): boolean {
  return summary.queries.every((q) => q.error !== undefined || q.found === 0);
}

/** Whether the install probe is still running at `now`. Pure; unit-tested. */
export function installProbeActive(until: unknown, now: number): boolean {
  return typeof until === 'number' && now < until && until - now <= INSTALL_PROBE_WINDOW_MS;
}

interface SessionLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

function session(): SessionLike | null {
  return (browser.storage as unknown as { session?: SessionLike }).session ?? null;
}

async function probeRound(): Promise<PageReadSummary | null> {
  const repair = pageReaderHeal();
  if (!repair) return null;
  return askPageReadersToReadNow(browser.tabs, pageReadWaiters, { patterns: PAGE_READER_TAB_PATTERNS, heal: repair });
}

/**
 * One round of the install probe: every open page-reader tab is asked to
 * read now, and one that doesn't answer (its copy is cut off, or was never
 * there) gets the scripts injected and is asked again. Once a round finds a
 * tab the probe is done; until then the heartbeat repeats it
 * (continueInstallProbe) for INSTALL_PROBE_WINDOW_MS.
 */
async function runProbe(until: number | null): Promise<PageReadSummary | null> {
  const summary = await probeRound();
  const store = session();
  if (!summary || !store) return summary;
  if (!probeFoundNoTabs(summary)) await store.set({ [INSTALL_PROBE_KEY]: null });
  else if (until !== null) await store.set({ [INSTALL_PROBE_KEY]: until });
  return summary;
}

/** Safari, on install/update. Resolves null on Chrome and Edge (no repair there). */
export function startInstallProbe(now: number = Date.now()): Promise<PageReadSummary | null> {
  if (!pageReaderHeal()) return Promise.resolve(null);
  return runProbe(now + INSTALL_PROBE_WINDOW_MS);
}

/** Safari, on the heartbeat: another round while the probe is still running, else null. */
export async function continueInstallProbe(now: number = Date.now()): Promise<PageReadSummary | null> {
  const store = session();
  if (!pageReaderHeal() || !store) return null;
  const until = (await store.get(INSTALL_PROBE_KEY))[INSTALL_PROBE_KEY];
  if (!installProbeActive(until, now)) return null;
  return runProbe(null);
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

/**
 * Safari, on the heartbeat (caller checks consent): for each page reader
 * whose reading is stale with its tab open, ask that tab to read now,
 * repairing it if it doesn't answer. Cheap when nothing is stale: a few
 * storage reads. Without storage.session (to remember tries) it does nothing.
 */
export async function checkStalePageReaders(now: number = Date.now()): Promise<{ pattern: PageReaderPattern; reads: PageReadSummary }[]> {
  const store = session();
  const repair = pageReaderHeal();
  if (!repair || !store) return [];
  const tries = ((await store.get(LAST_TRY_KEY))[LAST_TRY_KEY] ?? {}) as Record<string, number>;
  const done: { pattern: PageReaderPattern; reads: PageReadSummary }[] = [];
  for (const { pattern, snapshot } of STALE_SITES) {
    const capturedAt = (await snapshot())?.capturedAt ?? null;
    if (!staleCheckDue(now, capturedAt, tries[pattern] ?? null)) continue;
    const open = (await findSiteTabs(browser.tabs, pattern)).tabs.filter((t) => !t.incognito);
    if (open.length === 0) continue;
    tries[pattern] = now;
    await store.set({ [LAST_TRY_KEY]: tries });
    done.push({ pattern, reads: await askPageReadersToReadNow(browser.tabs, pageReadWaiters, { patterns: [pattern], heal: repair }) });
  }
  return done;
}
