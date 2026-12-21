/**
 * Read traces for the page readers (Gemini app, Suno), built from the
 * status-only outcomes a "read now" already collects (page-readers.ts), and
 * for a reading a page reader sends on its own.
 *
 * Pure apart from the trace sink: unit-tested under node.
 */

import type { PageReaderPattern, PageReaderTabResult, PageReadOutcome, PageReadSummary } from './page-readers';
import { startTrace, type TraceRecorder, type TraceResult, type TraceTrigger } from './read-trace-core';

const SITES: readonly { pattern: PageReaderPattern; provider: 'geminiConsumer' | 'suno' }[] = [
  { pattern: 'https://gemini.google.com/*', provider: 'geminiConsumer' },
  { pattern: 'https://suno.com/*', provider: 'suno' },
];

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

function traceOutcome(t: TraceRecorder, o: PageReadOutcome): boolean {
  t.step('page-consent', o.consent === null ? 'skipped' : o.consent ? 'ok' : 'no-consent');
  if (o.mainWorld) t.step('main-world', o.mainWorld === 'answered' ? 'ok' : o.mainWorld === 'timeout' ? 'timeout' : 'skipped');
  const read = readWordResult(o.read);
  t.step('read', read);
  t.step('relay', relayResult(o.relay));
  return read === 'ok' && o.relay === 'ok';
}

/** Steps for one tab; true when its reading reached the background. */
function traceTab(t: TraceRecorder, r: PageReaderTabResult): boolean {
  if (r.result === 'skipped') {
    t.step('tab', 'skipped', r.reason);
    return false;
  }
  if (r.reattach) {
    // A re-attach only follows an ask nobody answered.
    t.step('ask', 'no-answer');
    const { attached, detail } = r.reattach;
    if (attached === 'none') t.step('reattach', detail === 'no access' ? 'no-access' : 'inject-failed');
    else t.step('reattach', 'ok', attached === 'some' ? 'partial' : undefined);
    if (attached === 'none') return false;
  }
  if (r.result === 'timeout') {
    t.step('ask', 'timeout');
    return false;
  }
  if (r.result === 'send-failed') {
    t.step('ask', 'no-answer');
    return false;
  }
  t.step('ask', 'ok');
  return traceOutcome(t, r.outcome);
}

/**
 * One trace per page-reader site asked in `summary`: the tab query, then each
 * tab's hops. A site with no open tab ends at `tabs no-tab`. The read
 * succeeded when any tab's reading reached the background.
 */
export function tracePageReads(summary: PageReadSummary, trigger: TraceTrigger, startedAt: number, now: () => number = Date.now): void {
  for (const query of summary.queries) {
    const site = SITES.find((s) => s.pattern === query.pattern);
    if (!site) continue;
    const t = startTrace(site.provider, trigger, { startedAt, now });
    if (query.error !== undefined) t.step('tabs', 'error');
    else if (query.found === 0) t.step('tabs', 'no-tab');
    else t.step('tabs', 'ok', query.found);
    let delivered = false;
    for (const tab of summary.tabs.filter((r) => r.pattern === query.pattern)) {
      if (traceTab(t, tab)) delivered = true;
    }
    t.outcome(delivered);
    t.end();
  }
}
