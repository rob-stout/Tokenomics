/**
 * One-shot read of a page-reader tab (Gemini app, Suno) without its content
 * scripts: the background runs one self-contained function in the tab with
 * `scripting.executeScript` and gets the reading back as the RETURN VALUE.
 *
 * Why: after an extension update, Safari cuts the content scripts in open
 * tabs off, and a copy injected into such a tab can't reach the new
 * background either (seen live, 2026-12-21: injected files ran, yet no
 * message of theirs ever arrived). executeScript's own result channel does
 * work there: the cookie readers read through such tabs the same way
 * (tab-fetch.ts). Chrome and Edge use it as the fallback when an injected
 * copy doesn't answer.
 *
 * The functions that run in the page are shared with the content scripts
 * (content/gemini-usage-fetch.ts, the same request gemini-main makes) or
 * mirror them with tests holding them equal (content/suno-billing-fetch.ts).
 * Parsing happens here, with the same code as the message path (gemini.ts
 * extractRpc + mapToSnapshot; suno.ts pickBilling). What comes back is
 * untrusted (a page can patch its own globals, and Gemini's function runs in
 * the page's world): only known status words pass, numbers go through the
 * same parsers and range checks, and no value is ever logged.
 *
 * Gates, checked here before anything runs in the tab: consent, not a
 * private window, site access, and a per-tab limit on failed one-shots so a
 * signed-out tab isn't read every minute.
 */

import {
  extractRpc,
  isPlausibleGeminiSnapshot,
  mapToSnapshot,
  parseWindows,
  unknownWindowFacts,
  type GeminiWindowEntry,
  type UnknownWindowFact,
} from './gemini';
import { fetchGeminiUsageInPage } from './content/gemini-usage-fetch';
import { fetchSunoBillingInPage } from './content/suno-billing-fetch';
import { allowedReadWord, errorLabel, isPrivateTab, ONE_SHOT_TIMEOUT_MS, type PageReaderOneShot, type PageReaderPattern, type PageReaderTab } from './page-readers';
import { hasBillingNumbers, pickBilling, SUNO_BILLING_FIELDS, SUNO_BILLING_URL, type SunoBilling } from './suno';
import type { ProviderUsageSnapshot } from './snapshot';

const GEMINI = 'https://gemini.google.com/*';
const SUNO = 'https://suno.com/*';

/** The in-page request's own limit: a little under the whole one-shot's. */
const IN_PAGE_FETCH_MS = ONE_SHOT_TIMEOUT_MS - 1_000;
export { MAX_GEMINI_RESPONSE_CHARS as MAX_RESPONSE_CHARS } from './content/gemini-usage-fetch';
import { MAX_GEMINI_RESPONSE_CHARS as MAX_RESPONSE_CHARS } from './content/gemini-usage-fetch';

/** Failed one-shots per tab within the window before it's left alone for a while. */
export const ONE_SHOT_FAILURE_LIMIT = 3;
export const ONE_SHOT_WINDOW_MS = 30 * 60_000;

export interface ExecuteScriptApi {
  executeScript(details: {
    target: { tabId: number };
    world: 'ISOLATED' | 'MAIN';
    func: (...args: never[]) => unknown;
    args: unknown[];
  }): Promise<{ result?: unknown }[]>;
}

export interface OneShotDeps {
  scripting: ExecuteScriptApi;
  hasConsent: () => Promise<boolean>;
  hasAccess: (pattern: string) => Promise<boolean>;
  /** The normal store paths (background.ts), given the tab (its id and privacy); reject when storing failed. */
  storeGemini: (snapshot: ProviderUsageSnapshot, tab: { id: number; incognito?: boolean }) => Promise<unknown>;
  storeSuno: (billing: SunoBilling, tab: { id: number; incognito?: boolean }) => Promise<unknown>;
  /** Failed one-shot times per tab id (storage.session in the background). */
  failures: { get(): Promise<Record<string, number[]>>; set(log: Record<string, number[]>): Promise<void> };
  now?: () => number;
  /** Diagnostics builds: runs first in a silent tab, for the log. */
  probe?: (tabId: number) => Promise<void>;
  /** Diagnostics builds: the windows parsed from a Gemini answer (shape and status facts only are logged). */
  onGeminiWindows?: (entries: GeminiWindowEntry[], unknown: UnknownWindowFact[]) => void;
}

type ShotResult = Awaited<ReturnType<PageReaderOneShot>>;

/** The tab's own answer, first frame only. */
function firstResult(results: unknown): unknown {
  return Array.isArray(results) ? (results[0] as { result?: unknown } | undefined)?.result : undefined;
}

function statusOf(raw: unknown): string {
  return allowedReadWord((raw as { status?: unknown } | null | undefined)?.status);
}

/** A Gemini answer to a reading, or a status word. Pure; unit-tested with hostile input. */
export function geminiFromAnswer(
  raw: unknown,
  now: number,
  onWindows?: (entries: GeminiWindowEntry[], unknown: UnknownWindowFact[]) => void,
): { snapshot: ProviderUsageSnapshot } | { read: string } {
  const status = statusOf(raw);
  if (status !== 'ok') return { read: status };
  const text = (raw as { text?: unknown }).text;
  if (typeof text !== 'string' || text.length > MAX_RESPONSE_CHARS) return { read: 'bad-shape' };
  const inner = extractRpc(text, 'jSf9Qc');
  if (inner === undefined) return { read: 'no-rpc-entry' };
  if (inner === null) return { read: 'parse-empty' };
  try {
    onWindows?.(parseWindows(inner), unknownWindowFacts(inner));
    const snapshot = mapToSnapshot(inner, now);
    return isPlausibleGeminiSnapshot(snapshot, now) ? { snapshot } : { read: 'bad-shape' };
  } catch {
    // e.g. a reset time no Date can hold
    return { read: 'bad-shape' };
  }
}

/** Suno billing numbers from the tab's answer, or a status word. Pure; unit-tested with hostile input. */
export function sunoFromAnswer(raw: unknown): { billing: SunoBilling } | { read: string } {
  const status = statusOf(raw);
  if (status !== 'ok') return { read: status };
  const billing = pickBilling((raw as { billing?: unknown }).billing);
  return hasBillingNumbers(billing) ? { billing } : { read: 'bad-shape' };
}

function recentFailures(log: Record<string, number[]>, tabId: number, now: number): number[] {
  const times = log[String(tabId)];
  return (Array.isArray(times) ? times : []).filter((t) => typeof t === 'number' && t <= now && now - t < ONE_SHOT_WINDOW_MS);
}

export function makeOneShot(deps: OneShotDeps): PageReaderOneShot {
  const now = deps.now ?? Date.now;
  // The failure log is read-modify-written: one change at a time, so two
  // one-shots starting together can't both see room under the limit.
  let logQueue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(work: () => Promise<T>): Promise<T> => {
    const next = logQueue.then(work, work);
    logQueue = next.catch(() => undefined);
    return next;
  };

  /**
   * Counts an attempt as failed BEFORE it runs, and takes it back once it
   * reads: a one-shot that never settles (a tab that hangs) still counts
   * toward the limit, so it isn't started again on every Refresh.
   */
  async function noteAttempt(tabId: number, at: number): Promise<void> {
    const log = await deps.failures.get().catch((): Record<string, number[]> => ({}));
    const next = { ...log, [String(tabId)]: [...recentFailures(log, tabId, at), at] };
    // Keep the most recently failed tabs only.
    const kept = Object.entries(next)
      .filter(([, times]) => Array.isArray(times) && times.length > 0)
      .sort((a, b) => Math.max(...a[1]) - Math.max(...b[1]))
      .slice(-32);
    await deps.failures.set(Object.fromEntries(kept)).catch(() => undefined);
  }

  async function forgetAttempt(tabId: number, at: number): Promise<void> {
    const log = await deps.failures.get().catch((): Record<string, number[]> => ({}));
    // Only this attempt's entry (two attempts can share a millisecond).
    const times = [...(log[String(tabId)] ?? [])];
    const index = times.indexOf(at);
    if (index >= 0) times.splice(index, 1);
    const next = { ...log };
    if (times.length > 0) next[String(tabId)] = times;
    else delete next[String(tabId)];
    await deps.failures.set(next).catch(() => undefined);
  }

  async function run(pattern: PageReaderPattern, tab: PageReaderTab & { id: number }): Promise<ShotResult> {
    const isGemini = pattern === GEMINI;
    const answer = firstResult(
      await deps.scripting.executeScript(
        isGemini
          ? { target: { tabId: tab.id }, world: 'MAIN', func: fetchGeminiUsageInPage, args: [IN_PAGE_FETCH_MS, MAX_RESPONSE_CHARS] }
          : { target: { tabId: tab.id }, world: 'ISOLATED', func: fetchSunoBillingInPage, args: [SUNO_BILLING_URL, [...SUNO_BILLING_FIELDS], IN_PAGE_FETCH_MS] },
      ),
    );
    // A reading (stored, or the same one just stored by another route) is
    // relay ok; a store that failed is relay failed.
    const stored = (store: Promise<unknown>): Promise<ShotResult> =>
      store.then(
        (): ShotResult => ({ read: 'ok', relay: 'ok' }),
        (err: unknown): ShotResult => ({ read: 'ok', relay: 'failed', detail: errorLabel(err) }),
      );
    if (isGemini) {
      const got = geminiFromAnswer(answer, now(), deps.onGeminiWindows);
      return 'read' in got ? { read: got.read, relay: 'skipped' } : stored(deps.storeGemini(got.snapshot, tab));
    }
    const got = sunoFromAnswer(answer);
    return 'read' in got ? { read: got.read, relay: 'skipped' } : stored(deps.storeSuno(got.billing, tab));
  }

  return async (pattern, tab) => {
    // Private windows are never read (isPrivateTab: a tab that doesn't say,
    // where the browser always says, counts as private); nothing runs in a
    // page before consent.
    if (isPrivateTab(tab)) return { read: 'none', relay: 'skipped', detail: 'private window' };
    if (pattern !== GEMINI && pattern !== SUNO) return { read: 'none', relay: 'skipped' };
    if (!(await deps.hasConsent().catch(() => false))) return { read: 'no-consent', relay: 'skipped' };
    if (!(await deps.hasAccess(pattern).catch(() => false))) return { read: 'no-access', relay: 'skipped' };
    const at = now();
    const admitted = await serialized(async () => {
      const log = await deps.failures.get().catch((): Record<string, number[]> => ({}));
      if (recentFailures(log, tab.id, at).length >= ONE_SHOT_FAILURE_LIMIT) return false;
      await noteAttempt(tab.id, at);
      return true;
    });
    if (!admitted) return { read: 'rate-limited', relay: 'skipped' };
    if (deps.probe) await deps.probe(tab.id).catch(() => undefined);
    let result: ShotResult;
    try {
      result = await run(pattern, tab);
    } catch (err) {
      // executeScript refused (the tab can't run scripts until it reloads).
      result = { read: 'cannot-run', relay: 'skipped', detail: errorLabel(err) };
    }
    if (result.read === 'ok') await serialized(() => forgetAttempt(tab.id, at));
    return result;
  };
}
