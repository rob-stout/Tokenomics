/**
 * `read.<provider>` self-test lines (`--diagnostics` builds, background only):
 * each provider read end to end through the real reader path, the same poll
 * the alarms run (so a run also stores fresh readings, as an alarm would).
 * One line per provider says how it ended and, for the Safari in-tab route,
 * which tab position was used and each request's fixed path and status.
 * Never a body, token, URL beyond the site's own paths, or account data.
 */

import browser from 'webextension-polyfill';
import type { ReadOutcome } from '../read-outcome';
import { isTabReadProvider } from '../site-requests';
import { hostOf, missingOrigins } from '../site-access';
import { lastTabTrace, type TabTrace } from '../tab-fetch';
import { getGeminiConsumerSnapshot, getSunoSnapshot } from '../storage';
import { askPageReadersToReadNow, describePageReads, type PageReaderPattern } from '../page-readers';
import { pageReadWaiters, repairOptions } from '../page-reader-background';
import { tracePageReads } from '../page-read-trace';
import type { ProviderId } from '../types';
import { describeError, type CheckResult } from './report';

/** Reads one provider the way its alarm does. Registered by background.ts. */
export type SelfTestReader = (provider: ProviderId) => Promise<ReadOutcome> | null;

let reader: SelfTestReader | null = null;

export function registerSelfTestReader(read: SelfTestReader): void {
  reader = read;
}

/** Every web provider, cookie readers first. */
export const READ_PROVIDERS: readonly ProviderId[] = [
  'claude',
  'chatgpt',
  'midjourney',
  'grok',
  'perplexity',
  'udio',
  'leonardo',
  'elevenlabs',
  'geminiConsumer',
  'suno',
];

/**
 * Read from their own page by a content script: the self-test asks the open
 * tab to read now, the same route as the popup's Refresh, and reports each hop.
 */
const PAGE_READERS: Partial<Record<ProviderId, { pattern: PageReaderPattern; snapshot: () => Promise<{ capturedAt: number } | null> }>> = {
  geminiConsumer: { pattern: 'https://gemini.google.com/*', snapshot: getGeminiConsumerSnapshot },
  suno: { pattern: 'https://suno.com/*', snapshot: getSunoSnapshot },
};

const OUTCOME_TEXT: Record<ReadOutcome, string> = {
  fresh: 'fresh reading',
  'no-tab': 'no tab open',
  'needs-reload': 'tab needs reload',
  'signed-out': 'signed out',
  backoff: 'skipped: rate-limited, backing off',
  'no-consent': 'skipped: no consent',
  'no-credentials': 'no session or token yet (signed out, or the site not visited)',
  estimate: 'no exact reading; local estimate kept',
};

/** `tabs 1, used #0, refused #0: …; GET /api/organizations 200, …`. */
export function describeTrace(trace: TabTrace | null): string {
  if (!trace) return '';
  const parts = [`tabs ${trace.tabs}`];
  if (trace.used !== null) parts.push(`used #${trace.used}`);
  if (trace.refused.length > 0) parts.push(`refused ${trace.refused.join(' / ')}`);
  const head = parts.join(', ');
  return trace.requests.length > 0 ? `${head}; ${trace.requests.join(', ')}` : head;
}

/** The HTTP status of the last request that wasn't a success, for `failed (<status>)`. */
export function failedStatus(trace: TabTrace | null): string | null {
  for (const request of [...(trace?.requests ?? [])].reverse()) {
    const status = /\s(\d{3})$/.exec(request)?.[1];
    if (status && !status.startsWith('2')) return status;
  }
  return null;
}

/** One `read.<provider>` result from how the read ended. Pure; unit-tested. */
export function readResult(
  provider: ProviderId,
  ended: { outcome: ReadOutcome } | { error: unknown },
  trace: TabTrace | null,
  ms: number,
): CheckResult {
  const name = `read.${provider}`;
  const traced = describeTrace(trace);
  const suffix = traced ? ` — ${traced}` : '';
  if ('outcome' in ended) return { name, status: 'ok', detail: `${OUTCOME_TEXT[ended.outcome]}${suffix}`, ms };
  const status = failedStatus(trace);
  return { name, status: 'fail', detail: `failed (${status ?? 'no HTTP status'}) ${describeError(ended.error)}${suffix}`, ms };
}

function age(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 1 ? 'under a minute ago' : `${minutes} min ago`;
}

/**
 * Longer than Refresh's limit: the self-test wants the tab's own answer
 * (including a relay that has to wake the background), not just "timeout".
 */
export const SELF_TEST_PAGE_READ_TIMEOUT_MS = 15_000;

async function pageReaderResult(provider: ProviderId, started: number): Promise<CheckResult> {
  const page = PAGE_READERS[provider];
  const name = `read.${provider}`;
  if (!page) return { name, status: 'skip', detail: 'no reader', ms: 0 };
  const askedAt = Date.now();
  const reads = await askPageReadersToReadNow(browser.tabs, pageReadWaiters, {
    timeoutMs: SELF_TEST_PAGE_READ_TIMEOUT_MS,
    patterns: [page.pattern],
    ...repairOptions(),
  });
  tracePageReads(reads, 'self-test', askedAt);
  // Read after the page read, so its age shows whether that read landed.
  const snapshot = await page.snapshot();
  const reading = snapshot ? `last reading ${age(Date.now() - snapshot.capturedAt)}` : 'no reading yet';
  return {
    name,
    status: 'ok',
    detail: `read in its own page; ${describePageReads(reads)}; ${reading}`,
    ms: Math.round(performance.now() - started),
  };
}

async function readOne(provider: ProviderId): Promise<CheckResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const missing = await missingOrigins(provider, browser.permissions);
  if (missing.length > 0) {
    return { name: `read.${provider}`, status: 'ok', detail: `not granted (${missing.map(hostOf).join(', ')})`, ms: elapsed() };
  }
  if (PAGE_READERS[provider]) return pageReaderResult(provider, started);
  const run = reader?.(provider);
  if (!run) return { name: `read.${provider}`, status: 'skip', detail: 'no reader registered', ms: elapsed() };
  const trace = () => (isTabReadProvider(provider) ? lastTabTrace(provider) : null);
  try {
    return readResult(provider, { outcome: await run }, trace(), elapsed());
  } catch (err) {
    return readResult(provider, { error: err }, trace(), elapsed());
  }
}

/** Every provider, one after another (caller gates on consent). */
/**
 * `true 0, false 5, missing 0`: how many listed tabs say they are in a
 * private window, say they are not, or don't say. Counts only. Keeps an eye
 * on page-readers.ts isPrivateTab's assumption that every listed tab says
 * (Safari 27.2: always did), since a tab that doesn't is never read.
 */
export function describeIncognitoFlags(tabs: readonly { incognito?: unknown }[]): string {
  const count = (test: (v: unknown) => boolean) => tabs.filter((t) => test(t.incognito)).length;
  return `true ${count((v) => v === true)}, false ${count((v) => v === false)}, missing ${count((v) => typeof v !== 'boolean')}`;
}

export async function readChecks(onResult: (r: CheckResult) => void | Promise<void>): Promise<void> {
  try {
    const started = performance.now();
    const tabs = await browser.tabs.query({});
    await onResult({ name: 'tabs.incognito', status: 'ok', detail: describeIncognitoFlags(tabs), ms: Math.round(performance.now() - started) });
  } catch (err) {
    await onResult({ name: 'tabs.incognito', status: 'fail', detail: describeError(err), ms: 0 });
  }
  for (const provider of READ_PROVIDERS) {
    try {
      await onResult(await readOne(provider));
    } catch (err) {
      await onResult({ name: `read.${provider}`, status: 'fail', detail: `selftest crashed: ${describeError(err)}`, ms: 0 });
    }
  }
}
