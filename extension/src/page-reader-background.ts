/**
 * The background's side of the page readers (Gemini, Suno), shared by
 * Refresh, the self-test, install/update and the stale check:
 *   - one set of pending "read now" asks (and liveness pings), so any
 *     PAGE_READ_DONE or PAGE_READER_PONG settles them;
 *   - the per-tab repair a "read now" falls back on when a tab has no live
 *     copy (reattach.ts): consent-gated, one injection per tab at a time, at
 *     most REPAIR_LIMIT per tab until a copy there answers again;
 *   - after install/update (repeated on the existing one-minute heartbeat
 *     for 10 minutes until each site's tab is found), and on the heartbeat
 *     when a reading has gone stale, a "read now" that repairs a silent tab.
 *     Nothing is injected without a ping nobody answered.
 *
 * Every build has the `scripting` permission. Safari-only parts (the
 * all-tabs fallback) live where they're used.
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
import { getGeminiConsumerSnapshot, getSunoSnapshot, hasConsent } from './storage';
import { SAFARI_BUILD } from './site-access';

export const pageReadWaiters = createPageReadWaiters();

interface SessionLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

function session(): SessionLike | null {
  return (browser.storage as unknown as { session?: SessionLike }).session ?? null;
}

// ── Repair ──────────────────────────────────────────────────────────────────

/**
 * Repairs per tab before giving up on it. A copy that answers a ping resets
 * the count (forgetRepairs), so a tab that reloads (its manifest copy then
 * answers) or a repair that worked starts afresh; a tab whose injected
 * copies never answer is left alone instead of being injected into again on
 * every Refresh and stale check.
 */
export const REPAIR_LIMIT = 2;
const REPAIRS_KEY = 'tokenomicsPageReaderRepairs';
const REPAIRS_KEPT = 32;

export interface RepairCounts {
  get(): Promise<Record<string, number>>;
  set(counts: Record<string, number>): Promise<void>;
}

function sessionCounts(): RepairCounts {
  return {
    get: async () => ((await session()?.get(REPAIRS_KEY))?.[REPAIRS_KEY] ?? {}) as Record<string, number>,
    set: async (counts) => void (await session()?.set({ [REPAIRS_KEY]: counts })),
  };
}

/** Builds the repair from its parts; exported for tests. */
export function makeHeal(
  api: ReattachApi,
  { consent = hasConsent, counts = sessionCounts() }: { consent?: () => Promise<boolean>; counts?: RepairCounts } = {},
): PageReaderHeal {
  const inject = oneInjectionPerTab((pattern, tabId) => injectInto(api, pattern, tabId));
  return async (pattern, tabId) => {
    // Nothing is put into a page before the user has agreed.
    if (!(await consent().catch(() => false))) return { attached: 'none', detail: 'no consent' };
    if (!(await hasAccess(api, pattern))) return { attached: 'none', detail: 'no access' };
    const all = await counts.get().catch((): Record<string, number> => ({}));
    const done = all[String(tabId)] ?? 0;
    if (done >= REPAIR_LIMIT) return { attached: 'none', detail: 'repair limit' };
    const kept = Object.entries({ ...all, [String(tabId)]: done + 1 }).slice(-REPAIRS_KEPT);
    await counts.set(Object.fromEntries(kept)).catch(() => undefined);
    const report = await inject(pattern, tabId);
    const inCount = report.scripts.filter((s) => s.error === undefined).length;
    return { attached: report.ok ? 'all' : inCount > 0 ? 'some' : 'none', detail: describeInject(report) };
  };
}

/** A live copy answered in this tab: its repair count starts afresh. */
export async function forgetRepairs(tabId: number | undefined, counts: RepairCounts = sessionCounts()): Promise<void> {
  if (typeof tabId !== 'number') return;
  const all = await counts.get().catch((): Record<string, number> => ({}));
  if (!(String(tabId) in all)) return;
  delete all[String(tabId)];
  await counts.set(all).catch(() => undefined);
}

let heal: PageReaderHeal | null = null;

/** The repair for a tab with no live copy. Undefined if the browser has no scripting API. */
export function pageReaderHeal(): PageReaderHeal | undefined {
  const scripting = (browser as unknown as { scripting?: { executeScript?: unknown } }).scripting;
  if (typeof scripting?.executeScript !== 'function') return undefined;
  heal ??= makeHeal({ permissions: browser.permissions, scripting: scripting as ReattachApi['scripting'] });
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
const INSTALL_PROBE_KEY = 'tokenomicsInstallProbe';

/** The probe's state: until when, and the sites still being looked for. */
export interface InstallProbe {
  until: number;
  sites: PageReaderPattern[];
}

/** Sites whose tab a probe round found: done for this probe. */
export function sitesFound(summary: PageReadSummary): PageReaderPattern[] {
  return summary.queries.filter((q) => q.found > 0).map((q) => q.pattern);
}

/** Whether the install probe is still running at `now`. Pure; unit-tested. */
export function installProbeActive(probe: unknown, now: number): probe is InstallProbe {
  const p = probe as Partial<InstallProbe> | null | undefined;
  return (
    typeof p?.until === 'number' &&
    now < p.until &&
    p.until - now <= INSTALL_PROBE_WINDOW_MS &&
    Array.isArray(p.sites) &&
    p.sites.length > 0
  );
}

async function runProbe(probe: InstallProbe): Promise<PageReadSummary | null> {
  const repair = pageReaderHeal();
  if (!repair) return null;
  const summary = await askPageReadersToReadNow(browser.tabs, pageReadWaiters, { patterns: probe.sites, heal: repair });
  const found = new Set(sitesFound(summary));
  await session()?.set({ [INSTALL_PROBE_KEY]: { until: probe.until, sites: probe.sites.filter((s) => !found.has(s)) } });
  return summary;
}

/** On install/update. Records the probe first, so the heartbeat carries on if this round is cut short. */
export async function startInstallProbe(now: number = Date.now()): Promise<PageReadSummary | null> {
  if (!pageReaderHeal()) return null;
  const probe: InstallProbe = { until: now + INSTALL_PROBE_WINDOW_MS, sites: [...PAGE_READER_TAB_PATTERNS] };
  await session()?.set({ [INSTALL_PROBE_KEY]: probe });
  return runProbe(probe);
}

/** On the heartbeat: another round for the sites still unfound, while the probe runs; else null. */
export async function continueInstallProbe(now: number = Date.now()): Promise<PageReadSummary | null> {
  const store = session();
  if (!pageReaderHeal() || !store) return null;
  const probe = (await store.get(INSTALL_PROBE_KEY))[INSTALL_PROBE_KEY];
  if (!installProbeActive(probe, now)) return null;
  return runProbe(probe);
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
 * On the heartbeat (caller checks consent): for each page reader whose
 * reading is stale, ask its open tabs to read now, repairing a silent one.
 * The try is recorded whether or not a tab is open, so someone who never
 * uses these sites costs a few storage reads a minute and one tab query per
 * 12 minutes. Sites run in parallel (a background service worker must
 * finish well inside its lifetime). Without storage.session it does nothing.
 */
export async function checkStalePageReaders(now: number = Date.now()): Promise<{ pattern: PageReaderPattern; reads: PageReadSummary }[]> {
  const store = session();
  const repair = pageReaderHeal();
  if (!repair || !store) return [];
  const tries = ((await store.get(LAST_TRY_KEY))[LAST_TRY_KEY] ?? {}) as Record<string, number>;
  const due: PageReaderPattern[] = [];
  for (const { pattern, snapshot } of STALE_SITES) {
    const capturedAt = (await snapshot())?.capturedAt ?? null;
    if (staleCheckDue(now, capturedAt, tries[pattern] ?? null)) due.push(pattern);
  }
  if (due.length === 0) return [];
  for (const pattern of due) tries[pattern] = now;
  await store.set({ [LAST_TRY_KEY]: tries });
  const open = await openSites(due);
  return Promise.all(
    open.map(async (pattern) => ({
      pattern,
      reads: await askPageReadersToReadNow(browser.tabs, pageReadWaiters, { patterns: [pattern], heal: repair }),
    })),
  );
}

/** The sites among `patterns` with a non-private tab open, from one listing of all tabs. */
async function openSites(patterns: readonly PageReaderPattern[]): Promise<PageReaderPattern[]> {
  const all = await browser.tabs.query({}).catch(() => []);
  const hosts = new Set(all.filter((t) => !t.incognito && t.url).map((t) => hostOf(t.url ?? '')));
  // Safari may leave `url` out of a listing it would fill a moment later;
  // there, with tabs open but none showing a url, ask every due site and let
  // the per-site lookup (with its own fallback) decide.
  const blind = SAFARI_BUILD && all.length > 0 && !all.some((t) => typeof t.url === 'string');
  return patterns.filter((p) => blind || hosts.has(p.replace(/^https:\/\//, '').replace(/\/\*$/, '')));
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}
