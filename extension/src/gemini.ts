/**
 * Gemini consumer usage reader — parses the jSf9Qc batchexecute RPC.
 *
 * The usage data lives on gemini.google.com/usage and is fetched from a
 * batchexecute endpoint that requires page-context tokens (XSRF, f.sid, bl).
 * Those tokens expire and aren't available in the service worker, so this
 * module is called from a MAIN-world content script that replays the RPC
 * with the page's own credentials, then relays the parsed snapshot to the SW.
 *
 * Payload shape (jSf9Qc inner payload, schema version 1):
 *   [schemaVer, [ [remaining, utilFraction, periodType, [[resetEpochSec, resetNanos]]], … ], boolFlag]
 *
 * Since late Nov 2026 each window has 7 elements and index6 = the window's cap
 * (e.g. [12096,0,2,[[secs,nanos]],null,null,12096]); see utilizationFraction().
 *
 * periodType 1 = 5-Hour rolling window (omitted while idle), periodType 2 =
 * Weekly window. Type 6 is a third entry, always present, no reset (seen
 * live Dec 2026); not shown yet, see pickWindows.
 *   - index0 = remaining compute units (counts DOWN as you use Gemini)
 *   - index1 = utilization as a 0–1 fraction (i.e. used / cap)
 * So utilization% = index1 * 100. (Confirmed 2026-06-02 via a before/after
 * capture: a task that burned 227 units took 5h index0 600→373 and index1
 * 0→0.38 = 227/600; weekly index0 12096→11869, index1 0→0.0187 = 227/12096.
 * At 0% the two fields are indistinguishable, which is why the initial
 * `[cap, used]` reading looked plausible — it wasn't.)
 */

import type { ProviderUsageSnapshot, WindowUsage } from './snapshot';

const FIVE_HOUR_SEC = 5 * 3600;
const WEEK_SEC = 7 * 86400;

/**
 * Strip the batchexecute envelope and return the decoded inner payload for
 * the given rpcid: `undefined` when the response has no entry for it, null
 * when it has one whose payload doesn't decode. Never throws.
 *
 * The envelope looks like:
 *   )]}'
 *   <length>\n
 *   [["wrb.fr","jSf9Qc","<JSON-escaped inner payload>",null,null,null,"generic"],…]
 */
export function extractRpc(responseText: string, rpcid: string): unknown | null | undefined {
  for (const line of responseText.split('\n')) {
    if (!line.startsWith('[["wrb.fr"')) continue;
    let outer: unknown;
    try {
      outer = JSON.parse(line);
    } catch {
      continue;
    }
    if (!Array.isArray(outer)) continue;
    for (const entry of outer) {
      if (
        Array.isArray(entry) &&
        entry[0] === 'wrb.fr' &&
        entry[1] === rpcid &&
        typeof entry[2] === 'string'
      ) {
        try {
          return JSON.parse(entry[2]);
        } catch {
          return null;
        }
      }
    }
  }
  return undefined;
}

/**
 * Map the decoded jSf9Qc inner payload to a ProviderUsageSnapshot.
 *
 * Pure function — exported for unit testing. Takes the raw decoded array
 * (result of JSON.parse on entry[2]) and a "now" timestamp in milliseconds.
 */
export function mapToSnapshot(
  inner: unknown,
  now: number = Date.now(),
): ProviderUsageSnapshot {
  const { shortWindow, longWindow } = pickWindows(parseWindows(inner), now);
  return {
    provider: 'geminiConsumer',
    // Fallback shortWindow so the snapshot is always renderable even if the
    // RPC returns an empty windows array (e.g. account with no quota configured).
    shortWindow: shortWindow ?? {
      label: '5-Hour Window',
      utilization: 0,
      resetsAt: '',
      windowDurationSec: FIVE_HOUR_SEC,
    },
    longWindow,
    extras: {},
    // jSf9Qc carries no plan/tier field — the cap values in the live response
    // *could* be used to infer tier (Free=600, AI Plus=1200, …) but Google has
    // already shifted these twice since launch (May 17 → May 28), so we read
    // the live numbers rather than hardcoding a lookup table that will rot.
    // A manual override selector (like ChatGPT's) can be added in a follow-up.
    planLabel: 'Gemini',
    capturedAt: now,
    // Real numbers from the endpoint — not a local counter like ChatGPT.
    estimated: false,
  };
}

/** One window entry of the payload, reduced to what the mapping needs. */
export interface GeminiWindowEntry {
  periodType: number;
  /** 0–100, rounded and clamped. */
  utilization: number;
  /** Seconds since the epoch, 0 when the entry has none. */
  resetSec: number;
  /** How many elements the entry had (7 since late Nov 2026). */
  length: number;
}

/** The payload's window entries, in order. Pure. */
export function parseWindows(inner: unknown): GeminiWindowEntry[] {
  // inner = [schemaVer, [ window, … ], boolFlag]
  const windows: unknown[] = Array.isArray((inner as unknown[] | null)?.[1]) ? ((inner as unknown[])[1] as unknown[]) : [];
  return windows.map((w) => ({
    periodType: num((w as unknown[])?.[2]),
    // index0 is *remaining* units; the utilization comes from the cap (index6)
    // or the index1 fraction. See the header note.
    utilization: Math.min(100, Math.max(0, Math.round(utilizationFraction(w) * 100))),
    // Reset is in [[epochSec, nanos]] — only epochSec matters.
    resetSec: num(((w as unknown[])?.[3] as unknown[][])?.[0]?.[0]),
    length: Array.isArray(w) ? w.length : 0,
  }));
}

const FIVE_HOUR_TYPE = 1;
const WEEKLY_TYPE = 2;

/**
 * Which entries fill the two bars. Deterministic:
 *   - short bar ("5-Hour Window"): ONLY type 1. Google omits it while the
 *     5-hour window is idle; then the bar is idle (mapToSnapshot: 0%, no
 *     reset line, no pace dot), never another type's value.
 *   - long bar ("Weekly"): type 2; with none, an unknown entry that resets
 *     five to eight days out (a week-long window by its reset).
 *   - every other entry is not shown. Type 6 is always there (seen live,
 *     Dec 2026, beside 1 and 2, with no reset); it is probably Google's
 *     paid top-up credits and will get its own row once real data is seen.
 *     It stays out of the stored and synced snapshot; the self-test logs
 *     facts about it (windowFacts).
 * Of several entries of one type, the one with a reset time wins, then the
 * higher utilization. Never "Window N".
 */
export function pickWindows(entries: readonly GeminiWindowEntry[], now: number): { shortWindow: WindowUsage | null; longWindow: WindowUsage | null } {
  const better = (a: GeminiWindowEntry, b: GeminiWindowEntry) =>
    Number(b.resetSec > 0) - Number(a.resetSec > 0) || b.utilization - a.utilization || a.periodType - b.periodType;
  const daysOut = (e: GeminiWindowEntry) => (e.resetSec * 1000 - now) / 86_400_000;
  const weekByReset = (e: GeminiWindowEntry) =>
    e.periodType !== FIVE_HOUR_TYPE && e.resetSec > 0 && daysOut(e) >= 5 && daysOut(e) <= 8;
  const short = entries.filter((e) => e.periodType === FIVE_HOUR_TYPE).sort(better)[0];
  const weekly =
    entries.filter((e) => e.periodType === WEEKLY_TYPE).sort(better)[0] ?? entries.filter(weekByReset).sort(better)[0];

  const shortWindow: WindowUsage | null = short
    ? { label: '5-Hour Window', utilization: short.utilization, resetsAt: isoOrEmpty(short.resetSec), windowDurationSec: FIVE_HOUR_SEC }
    : null;
  const longWindow: WindowUsage | null = weekly
    ? { label: 'Weekly', utilization: weekly.utilization, resetsAt: isoOrEmpty(weekly.resetSec), windowDurationSec: WEEK_SEC }
    : null;
  return { shortWindow, longWindow };
}

/** resetSec 0 means none could be read: leave it empty rather than show the epoch. */
function isoOrEmpty(resetSec: number): string {
  return resetSec > 0 ? new Date(resetSec * 1000).toISOString() : '';
}

/**
 * Self-test builds: the shape of the windows, numbers and booleans only (no
 * utilization or remaining values), to learn new payload shapes live.
 * `types [6,2], reset [no,yes], lengths [7,7]`.
 */
export function describeWindowShape(entries: readonly { periodType: number; resetSec?: number; hasReset?: boolean; length: number }[]): string {
  const list = entries.slice(0, 8);
  const types = list.map((e) => (Number.isInteger(e.periodType) && e.periodType >= 0 && e.periodType < 1000 ? e.periodType : -1));
  const resets = list.map((e) => ((e.hasReset ?? (e.resetSec ?? 0) > 0) ? 'yes' : 'no'));
  const lengths = list.map((e) => (Number.isInteger(e.length) && e.length >= 0 && e.length < 100 ? e.length : -1));
  return `types [${types.join(',')}], reset [${resets.join(',')}], lengths [${lengths.join(',')}]`;
}

/**
 * Self-test builds: status-only facts about each entry of a type that isn't
 * shown (1 and 2 are), to learn what type 6 is: whether its utilization
 * (index1) and remaining (index0) fields are zero, whether its cap (index6)
 * equals the 5-hour or the weekly cap, and a fingerprint of those three
 * values that is compared in memory (never logged, never stored).
 */
export interface UnknownWindowFact {
  periodType: number;
  utilZero: boolean;
  remainingZero: boolean;
  cap: 'short' | 'weekly' | 'other' | 'none';
  fingerprint: string;
}

export function unknownWindowFacts(inner: unknown): UnknownWindowFact[] {
  const windows: unknown[] = Array.isArray((inner as unknown[] | null)?.[1]) ? ((inner as unknown[])[1] as unknown[]) : [];
  const capOf = (w: unknown): number | null => {
    const cap = (w as unknown[] | null)?.[6];
    return typeof cap === 'number' && Number.isFinite(cap) ? cap : null;
  };
  const typed = windows.map((w) => ({ w, type: num((w as unknown[])?.[2]) }));
  const shortCap = capOf(typed.find((t) => t.type === FIVE_HOUR_TYPE)?.w ?? null);
  const weeklyCap = capOf(typed.find((t) => t.type === WEEKLY_TYPE)?.w ?? null);
  return typed
    .filter((t) => t.type !== FIVE_HOUR_TYPE && t.type !== WEEKLY_TYPE)
    .slice(0, 4)
    .map(({ w, type }) => {
      const cap = capOf(w);
      const values = [num((w as unknown[])?.[0]), num((w as unknown[])?.[1]), cap ?? -1];
      return {
        periodType: type,
        utilZero: num((w as unknown[])?.[1]) === 0,
        remainingZero: num((w as unknown[])?.[0]) === 0,
        cap: cap === null ? 'none' : cap === shortCap ? 'short' : cap === weeklyCap ? 'weekly' : 'other',
        fingerprint: fingerprintOf(values.join('|')),
      };
    });
}

/** A short one-way hash, only to tell "changed since last read" in memory. */
function fingerprintOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/**
 * `type 6: util zero, remaining zero, cap=none, first` per unknown entry, with
 * `changed|same|first` against `previous` (type → fingerprint), which it
 * updates. Words only: no number from the payload but the type.
 */
export function describeUnknownWindows(facts: readonly Partial<UnknownWindowFact>[], previous: Map<number, string>): string {
  return facts
    .slice(0, 4)
    .map((f) => {
      const type = Number.isInteger(f.periodType) && (f.periodType as number) >= 0 && (f.periodType as number) < 1000 ? (f.periodType as number) : -1;
      const fp = typeof f.fingerprint === 'string' ? f.fingerprint : '';
      const last = previous.get(type);
      const change = last === undefined ? 'first' : last === fp ? 'same' : 'changed';
      previous.set(type, fp);
      const cap = f.cap === 'short' || f.cap === 'weekly' || f.cap === 'other' ? f.cap : 'none';
      return `type ${type}: util ${f.utilZero === true ? 'zero' : 'nonzero'}, remaining ${f.remainingZero === true ? 'zero' : 'nonzero'}, cap=${cap}, ${change}`;
    })
    .join('; ');
}

/**
 * Utilization 0-1. Newer payloads carry the window's cap at index 6, which
 * makes (cap - remaining) / cap exact; older ones only have the index1
 * fraction, so fall back to that.
 */
function utilizationFraction(win: unknown): number {
  const w = win as unknown[] | null;
  const remaining = w?.[0];
  const cap = w?.[6];
  if (
    typeof cap === 'number' && Number.isFinite(cap) && cap > 0 &&
    typeof remaining === 'number' && Number.isFinite(remaining)
  ) {
    return (cap - remaining) / cap;
  }
  return num(w?.[1]);
}

/** Safely coerce to a finite number; returns 0 for anything else. */
function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

// ── Plausibility (a reading from a page is untrusted) ────────────────────────

/** Reset times outside this window around now are not a usage window's. */
export const RESET_PAST_MS = 24 * 3600_000;
export const RESET_FUTURE_MS = 8 * 24 * 3600_000;

/**
 * Whether a Gemini usage snapshot is fit to store and send to the Mac app:
 * the right provider, utilizations 0–100, reset times empty or within a day
 * back and eight days ahead, short labels. Its numbers come from a page (the
 * content script's message, or a one-shot read in the page's own world),
 * which the page itself could have tampered with. Pure; unit-tested.
 */
export function isPlausibleGeminiSnapshot(snapshot: unknown, now: number): snapshot is ProviderUsageSnapshot {
  const s = snapshot as Partial<ProviderUsageSnapshot> | null | undefined;
  if (!s || s.provider !== 'geminiConsumer' || !s.shortWindow) return false;
  const windowOk = (w: unknown): boolean => {
    const win = w as Partial<WindowUsage> | null;
    if (!win || typeof win !== 'object') return false;
    if (typeof win.utilization !== 'number' || !Number.isFinite(win.utilization) || win.utilization < 0 || win.utilization > 100) return false;
    if (typeof win.label !== 'string' || win.label.length > 40) return false;
    // 0: a window whose length isn't known (pickWindows), drawn without a pace dot.
    if (typeof win.windowDurationSec !== 'number' || !Number.isFinite(win.windowDurationSec) || win.windowDurationSec < 0) return false;
    if (win.resetsAt === '') return true;
    if (typeof win.resetsAt !== 'string') return false;
    const at = Date.parse(win.resetsAt);
    return Number.isFinite(at) && at >= now - RESET_PAST_MS && at <= now + RESET_FUTURE_MS;
  };
  return windowOk(s.shortWindow) && (s.longWindow === null || s.longWindow === undefined || windowOk(s.longWindow));
}
