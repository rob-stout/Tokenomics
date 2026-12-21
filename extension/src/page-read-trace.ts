/**
 * Read traces for the page readers (Gemini app, Suno), built from the
 * status-only outcomes a "read now" already collects (page-readers.ts), and
 * for a reading a page reader sends on its own.
 *
 * One read, one trace: a reading that arrives while a "read now" is waiting
 * on its tab is that read's answer, so its store and sync steps are folded
 * into the read-now trace (`holdForReadNow`) instead of leaving a second one.
 *
 * Pure apart from the trace sink: unit-tested under node.
 */

import type { PageReaderPattern, PageReaderQuery, PageReaderTabResult, PageReadOutcome, PageReadSummary } from './page-readers';
import { startTrace, stepFails, type TraceRecorder, type TraceResult, type TraceStep, type TraceTrigger } from './read-trace-core';

type Site = PageReadOutcome['site'];

const SITES: readonly { pattern: PageReaderPattern; provider: 'geminiConsumer' | 'suno'; site: Site }[] = [
  { pattern: 'https://gemini.google.com/*', provider: 'geminiConsumer', site: 'gemini' },
  { pattern: 'https://suno.com/*', provider: 'suno', site: 'suno' },
];

// ── Readings that belong to a read-now ─────────────────────────────────────

/** Store/sync steps of readings received while a read-now waited on their tab. */
const held = new Map<string, TraceStep[]>();
/** A read-now that timed out never collects its reading; keep only a few. */
const MAX_HELD = 8;

/**
 * The steps of a reading received while a read-now waits on its tab: kept
 * for that read-now's trace (the caller discards its own trace).
 */
export function holdForReadNow(site: Site, tabId: number, steps: readonly TraceStep[]): void {
  const key = `${site}:${tabId}`;
  held.delete(key);
  held.set(key, steps.filter((s) => s.step !== 'consent'));
  while (held.size > MAX_HELD) {
    const oldest = held.keys().next().value;
    if (oldest === undefined) break;
    held.delete(oldest);
  }
}

function takeHeld(site: Site, tabId: number): TraceStep[] {
  const key = `${site}:${tabId}`;
  const steps = held.get(key) ?? [];
  held.delete(key);
  return steps;
}

/** Tests: start from nothing held. */
export function clearHeldReadings(): void {
  held.clear();
}

// ── Mapping the outcomes ───────────────────────────────────────────────────

/** A page reader's read word as a trace result. Unknown words are `error`. */
export function readWordResult(word: string): TraceResult {
  if (/^http-[1-5]\d\d$/.test(word)) return word as TraceResult;
  switch (word) {
    case 'ok':
      return 'ok';
    case 'gated':
    case 'no-consent':
      return 'no-consent';
    case 'no-tokens':
    case 'no-token':
      return 'signed-out';
    case 'network-error':
      return 'network-error';
    case 'timeout':
      return 'timeout';
    case 'no-rpc-entry':
    case 'parse-empty':
      return 'bad-shape';
    case 'none':
      return 'skipped';
    default:
      return 'error';
  }
}

function relayResult(relay: PageReadOutcome['relay']): TraceResult {
  if (relay === 'ok') return 'ok';
  if (relay === 'timeout') return 'timeout';
  if (relay === 'skipped') return 'skipped';
  return 'error';
}

/** A re-attach that put nothing in: no site access, a time limit, or an injection that failed. */
function reattachFailure(detail: string): TraceResult {
  if (detail === 'no access') return 'no-access';
  if (detail.startsWith('TimeoutError')) return 'timeout';
  return 'inject-failed';
}

function traceOutcome(t: TraceRecorder, o: PageReadOutcome, folded: readonly TraceStep[]): boolean {
  t.step('page-consent', o.consent === null ? 'skipped' : o.consent ? 'ok' : 'no-consent');
  if (o.mainWorld) t.step('main-world', o.mainWorld === 'answered' ? 'ok' : o.mainWorld === 'timeout' ? 'timeout' : 'skipped');
  const read = readWordResult(o.read);
  t.step('read', read);
  t.step('relay', relayResult(o.relay));
  for (const s of folded) t.step(s.step, s.result, s.detail, s.ms, s.tolerated);
  return read === 'ok' && o.relay === 'ok' && !folded.some(stepFails);
}

/** Steps for one tab; true when its reading reached the background and was kept. */
function traceTab(t: TraceRecorder, site: Site, r: PageReaderTabResult): boolean {
  if (r.result === 'skipped') {
    t.step('tab', 'skipped', r.reason);
    return false;
  }
  const folded = takeHeld(site, r.tabId);
  if (r.reattach) {
    // A re-attach only follows an ask nobody answered.
    t.step('ask', 'no-answer');
    const { attached, detail } = r.reattach;
    if (attached === 'none') {
      t.step('reattach', reattachFailure(detail));
      return false;
    }
    t.step('reattach', 'ok', attached === 'some' ? 'partial' : undefined);
  }
  if (r.result === 'timeout' || r.result === 'send-failed') {
    // Its reading may still have arrived (stored while we waited, the answer
    // itself late or lost): then the read worked, and the missing answer is
    // only noted.
    const late = folded.length > 0;
    t.step('ask', r.result === 'timeout' ? 'timeout' : 'no-answer', undefined, undefined, late);
    for (const s of folded) t.step(s.step, s.result, s.detail, s.ms, s.tolerated);
    return late && !folded.some(stepFails);
  }
  t.step('ask', 'ok');
  return traceOutcome(t, r.outcome, folded);
}

/**
 * The tab lookup. Tabs found (directly, or by the all-tabs fallback after an
 * empty or failed URL query) is `ok (<count>)`. None open is `no-tab`, a
 * gate: the read was not attempted, the same rule as the cookie readers'
 * Safari tab, so it is never a failure and never replaces one. A lookup
 * that failed with no fallback is `error`.
 */
function traceQuery(t: TraceRecorder, q: PageReaderQuery): 'tabs' | 'none' | 'failed' {
  if (q.found > 0) {
    t.step('tabs', 'ok', q.found);
    return 'tabs';
  }
  if (q.error !== undefined && !q.fallback) {
    t.step('tabs', 'error');
    return 'failed';
  }
  t.step('tabs', 'no-tab');
  return 'none';
}

/**
 * One trace per page-reader site asked in `summary`: the tab lookup, then
 * each tab's hops, then (when its reading arrived during the ask) the
 * reading's store and sync. The read worked when any tab's reading was
 * kept; with no tab to ask it was not attempted.
 */
export function tracePageReads(summary: PageReadSummary, trigger: TraceTrigger, startedAt: number, now: () => number = Date.now): void {
  for (const query of summary.queries) {
    const site = SITES.find((s) => s.pattern === query.pattern);
    if (!site) continue;
    const t = startTrace(site.provider, trigger, { startedAt, now });
    const lookup = traceQuery(t, query);
    let delivered = false;
    for (const tab of summary.tabs.filter((r) => r.pattern === query.pattern)) {
      if (traceTab(t, site.site, tab)) delivered = true;
    }
    const asked = summary.tabs.some((r) => r.pattern === query.pattern && r.result !== 'skipped');
    // No tab to ask (none open, or only discarded ones) is not a failed read; a failed lookup is.
    t.outcome(delivered ? 'ok' : !asked && lookup !== 'failed' ? 'not-attempted' : 'failed');
    t.end();
  }
}
