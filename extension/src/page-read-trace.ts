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
import { isGateResult, startTrace, stepFails, type TraceRecorder, type TraceResult, type TraceStep, type TraceTrigger } from './read-trace-core';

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
    case 'bad-shape':
      return 'bad-shape';
    // A one-shot read that couldn't run in the tab: reloading it is the fix.
    case 'cannot-run':
      return 'needs-reload';
    // Too many failed one-shots in this tab lately: left alone for a while.
    case 'rate-limited':
      return 'backoff';
    case 'none':
    // The tab had moved to another site by the time it was read.
    case 'wrong-site':
      return 'skipped';
    case 'no-access':
      return 'no-access';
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

/**
 * A re-attach that put nothing in, by its detail (page-readers.ts askTab,
 * page-reader-background.ts makeHeal). Gates (no consent in the page, no
 * site access, a tab not loaded or frozen) mean the read was not attempted;
 * `repair limit` is a repair deliberately not tried again; anything else is
 * a failed injection (or its time limit).
 */
function reattachResult(detail: string): TraceResult {
  switch (detail) {
    case 'no access':
      return 'no-access';
    case 'no consent':
      return 'no-consent';
    case 'tab not loaded':
    case 'tab frozen':
      return 'tab-not-ready';
    // Out of repairs for now, or the scripts wouldn't go in: the tab has no
    // live copy, and reloading it is the fix.
    case 'repair limit':
      return 'needs-reload';
    default:
      return detail.startsWith('TimeoutError') ? 'timeout' : 'needs-reload';
  }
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

type TabStatus = 'delivered' | 'not-attempted' | 'failed';

/**
 * A tab no copy answered, read once from the background (one-shot.ts):
 * `ping no-answer` and any repair are only noted, the `one-shot` step is the
 * read, then the reading's own store and sync. A one-shot that works is a
 * healthy read; one that can't run in the tab is `needs-reload`.
 */
function traceOneShot(t: TraceRecorder, r: PageReaderTabResult & { result: 'answered' }, folded: readonly TraceStep[]): TabStatus {
  t.step('ping', 'no-answer', undefined, undefined, true);
  if (r.reattach && r.reattach.detail !== 'not injected') {
    t.step('reattach', r.reattach.attached === 'none' ? reattachResult(r.reattach.detail) : 'ok', undefined, undefined, true);
  }
  const read = readWordResult(r.outcome.read);
  t.step('one-shot', read);
  for (const s of folded) t.step(s.step, s.result, s.detail, s.ms, s.tolerated);
  if (isGateResult(read)) return 'not-attempted';
  return read === 'ok' && r.outcome.relay !== 'failed' && !folded.some(stepFails) ? 'delivered' : 'failed';
}

/**
 * Steps for one tab: `tabs → ping → reattach → ask → page-consent →
 * main-world → read → relay` (then a folded reading's store/sync).
 */
function traceTab(t: TraceRecorder, site: Site, r: PageReaderTabResult): TabStatus {
  if (r.result === 'skipped') {
    t.step('tab', 'skipped', r.reason);
    return 'not-attempted';
  }
  const folded = takeHeld(site, r.tabId);
  if (r.via === 'one-shot' && r.result === 'answered') return traceOneShot(t, r, folded);
  if (r.ping === 'answered') t.step('ping', 'ok');
  if (r.reattach) {
    // A repair only follows a ping no live copy answered.
    const { attached, detail } = r.reattach;
    if (attached === 'none') {
      const result = reattachResult(detail);
      // A tab that can't be repaired for a gate reason (no consent, no
      // access, not loaded): its silence is explained, not a failure.
      // Out of repairs (or none would go in): the step to act on is the
      // reattach's needs-reload, so the missing ping answer is only noted.
      t.step('ping', 'no-answer', undefined, undefined, isGateResult(result) || result === 'needs-reload');
      t.step('reattach', result);
      return isGateResult(result) ? 'not-attempted' : 'failed';
    }
    t.step('ping', 'no-answer', undefined, undefined, true);
    t.step('reattach', 'ok', attached === 'some' ? 'partial' : undefined);
  }
  if (r.result === 'timeout' || r.result === 'send-failed') {
    // Its reading may still have arrived (stored while we waited, the answer
    // itself late or lost): then the read worked, and the missing answer is
    // only noted.
    const late = folded.length > 0;
    // Repaired and still silent: the tab needs a reload.
    const silent = r.result === 'timeout' ? 'timeout' : 'no-answer';
    t.step('ask', r.reattach && !late ? 'needs-reload' : silent, undefined, undefined, late);
    for (const s of folded) t.step(s.step, s.result, s.detail, s.ms, s.tolerated);
    return late && !folded.some(stepFails) ? 'delivered' : 'failed';
  }
  t.step('ask', 'ok');
  return traceOutcome(t, r.outcome, folded) ? 'delivered' : 'failed';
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
    const statuses = summary.tabs.filter((r) => r.pattern === query.pattern).map((tab) => traceTab(t, site.site, tab));
    // Any tab's reading kept: worked. Else any real failure (or a failed
    // lookup): failed. Else (no tab, only discarded ones, or each stopped at
    // a gate): not attempted.
    const failed = lookup === 'failed' || statuses.includes('failed');
    t.outcome(statuses.includes('delivered') ? 'ok' : failed ? 'failed' : 'not-attempted');
    t.end();
  }
}
