/**
 * Refresh for the page readers (Gemini app, Suno). Their usage can only be
 * read from inside the site's own tab (session tokens the background doesn't
 * have), so the background can't re-read them itself. Instead, on Refresh it
 * asks the script already running in each open tab to read now, and waits a
 * few seconds for them.
 *
 * Why not rely on the tab's own timer: browsers throttle or suspend timers in
 * background tabs (Safari especially), so a reading could sit minutes old.
 * A runtime message is delivered as an event, not a timer.
 *
 * Each hop reports how it ended as a small status (enums and HTTP status
 * numbers only: never a body, token, URL or account data), so the self-test
 * build can log why a read did or didn't land. Every failure here is
 * otherwise silent by design.
 *
 * Pure apart from the tabs API passed in, so it can be tested. Imported by
 * content scripts too (for the message guard), so it must not import the
 * browser polyfill.
 */

import { TimeoutError, withTimeout } from './timeout';

/** Background → page reader's ISOLATED content script: read now. */
export interface PageReadRequest {
  kind: 'PAGE_READ_NOW';
}

/**
 * How the in-page read went. Gemini: `ok | gated | no-tokens | http-<status> |
 * network-error | no-rpc-entry | parse-empty | script-error`. Suno: `ok |
 * no-consent | no-token | http-<status> | network-error | script-error`.
 * `none` when no read ran (no consent, or the MAIN-world script never answered).
 */
export type PageReadResult = string;

/** Whether the reading reached the background (`skipped`: nothing to send). */
export type RelayResult = 'ok' | 'failed' | 'timeout' | 'skipped';

export interface RelayReport {
  relay: RelayResult;
  /** `failed` only: the error's name and first message line, capped. */
  relayError?: string;
}

export interface PageReadOutcome extends RelayReport {
  site: 'gemini' | 'suno';
  /** The ISOLATED script's own consent check (null: the read threw before it said). */
  consent: boolean | null;
  /** Gemini only: whether its MAIN-world script answered READ_NOW. */
  mainWorld?: 'answered' | 'timeout' | 'not-asked';
  read: PageReadResult;
  /** `script-error` only: the error's name and first message line, capped. */
  error?: string;
}

/** The content script's answer once its read (if any) has reached the background. */
export interface PageReadDone {
  kind: 'PAGE_READ_DONE';
  outcome?: PageReadOutcome;
}

export function isPageReadRequest(message: unknown): message is PageReadRequest {
  return (message as { kind?: unknown } | null | undefined)?.kind === 'PAGE_READ_NOW';
}

/** Tabs of the page-reader sites (match the manifest's content_scripts). */
export const PAGE_READER_TAB_PATTERNS = ['https://gemini.google.com/*', 'https://suno.com/*'] as const;
export type PageReaderPattern = (typeof PAGE_READER_TAB_PATTERNS)[number];

/**
 * How long Refresh waits for one tab. The in-page request normally takes
 * well under 2 s; a tab that is suspended or has no listener must not hold
 * the spinner.
 */
export const PAGE_READ_TIMEOUT_MS = 6_000;

/**
 * How long a content script waits for the background to take a reading.
 * Bounded so a message Safari never answers can't leave a "read now" (or
 * Suno's shared in-flight read) waiting for ever.
 */
export const RELAY_TIMEOUT_MS = 5_000;

export interface PageReaderTab {
  id?: number;
  incognito?: boolean;
  discarded?: boolean;
}

export interface PageReaderTabsApi {
  query(query: { url: string }): Promise<PageReaderTab[]>;
  sendMessage(tabId: number, message: PageReadRequest): Promise<unknown>;
}

/** One `tabs.query` per pattern: how many tabs it returned, or why it threw. */
export interface PageReaderQuery {
  pattern: PageReaderPattern;
  found: number;
  error?: string;
}

export type PageReaderTabResult =
  | { pattern: PageReaderPattern; tabId: number; result: 'answered'; outcome: PageReadOutcome | null }
  | { pattern: PageReaderPattern; tabId: number; result: 'timeout' }
  | { pattern: PageReaderPattern; tabId: number; result: 'send-failed'; error: string }
  | { pattern: PageReaderPattern; tabId: number | null; result: 'skipped'; reason: 'incognito' | 'discarded' | 'no-id' };

export interface PageReadSummary {
  /** Tabs asked to read. */
  asked: number;
  /** Tabs that answered in time. */
  answered: number;
  queries: PageReaderQuery[];
  tabs: PageReaderTabResult[];
}

/** `Name: first message line`, capped. Error names and browser messages only. */
export function errorLabel(err: unknown): string {
  if (err instanceof Error || err instanceof DOMException) {
    const first = (err.message.split('\n')[0] ?? '').slice(0, 120);
    return first ? `${err.name}: ${first}` : err.name;
  }
  return typeof err === 'string' ? err.slice(0, 120) : 'unknown error';
}

/** Sends one reading to the background, bounded; reports how it went. Never rejects. */
export async function relayToBackground(
  send: () => Promise<unknown>,
  timeoutMs: number = RELAY_TIMEOUT_MS,
): Promise<RelayReport> {
  try {
    await withTimeout('relay to background', timeoutMs, send);
    return { relay: 'ok' };
  } catch (err) {
    if (err instanceof TimeoutError) return { relay: 'timeout' };
    return { relay: 'failed', relayError: errorLabel(err) };
  }
}

/** `undefined`, `null`, `object kind ACK`, `string`…: the reply's shape, never its contents. */
function replyShape(reply: unknown): string {
  if (reply === undefined) return 'undefined';
  if (reply === null) return 'null';
  const kind = (reply as { kind?: unknown }).kind;
  if (typeof reply === 'object') return typeof kind === 'string' ? `object kind ${kind.slice(0, 40)}` : 'object';
  return typeof reply;
}

/**
 * The `runtime.onMessage` listener for a page reader's content script. It
 * answers PAGE_READ_NOW and nothing else (undefined for every other message,
 * so it never claims a reply it doesn't own), and its answer never rejects: a
 * read that throws still comes back as PAGE_READ_DONE naming the error. A
 * rejected reply reaches the background as a bare `undefined` in Safari,
 * which said nothing about where the read broke.
 */
export function pageReadListener(
  site: PageReadOutcome['site'],
  read: () => Promise<Omit<PageReadOutcome, 'site'>>,
): (message: unknown) => Promise<PageReadDone> | undefined {
  return (message) => {
    if (!isPageReadRequest(message)) return undefined;
    let reading: Promise<Omit<PageReadOutcome, 'site'>>;
    try {
      reading = read();
    } catch (err) {
      reading = Promise.reject(err);
    }
    return reading.then(
      (outcome): PageReadDone => ({ kind: 'PAGE_READ_DONE', outcome: { ...outcome, site } }),
      (err: unknown): PageReadDone => ({
        kind: 'PAGE_READ_DONE',
        outcome: { site, consent: null, read: 'script-error', relay: 'skipped', error: errorLabel(err) },
      }),
    );
  };
}

/**
 * Page readers run in the top frame only (manifest `all_frames` is off). A
 * copy in a sub-frame (a browser that injects there anyway, or a re-attach)
 * must stay idle: it can't see the page's MAIN-world script, so it would
 * answer "read now" with a failure and could win the race for the reply.
 */
export function isTopFrame(win: { top: unknown }): boolean {
  return win.top === win;
}

function isPageReadDone(value: unknown): value is PageReadDone {
  return (value as Partial<PageReadDone> | null | undefined)?.kind === 'PAGE_READ_DONE';
}

async function askTab(
  tabs: PageReaderTabsApi,
  pattern: PageReaderPattern,
  tabId: number,
  timeoutMs: number,
): Promise<PageReaderTabResult> {
  const request: PageReadRequest = { kind: 'PAGE_READ_NOW' };
  try {
    const reply = await withTimeout('page read', timeoutMs, () => tabs.sendMessage(tabId, request));
    // A reply that isn't ours (e.g. undefined: no listener returned a promise)
    // counts as sent but not answered.
    if (!isPageReadDone(reply)) {
      return { pattern, tabId, result: 'send-failed', error: `no PAGE_READ_DONE reply (got ${replyShape(reply)})` };
    }
    return { pattern, tabId, result: 'answered', outcome: reply.outcome ?? null };
  } catch (err) {
    if (err instanceof TimeoutError) return { pattern, tabId, result: 'timeout' };
    return { pattern, tabId, result: 'send-failed', error: errorLabel(err) };
  }
}

function skipReason(tab: PageReaderTab): 'incognito' | 'discarded' | 'no-id' | null {
  if (tab.incognito === true) return 'incognito';
  if (tab.discarded === true) return 'discarded';
  if (typeof tab.id !== 'number') return 'no-id';
  return null;
}

/**
 * Asks every open page-reader tab to read now and resolves when all have
 * answered or timed out. Never rejects: a dead tab is not a failed refresh.
 * Private windows are left out (their usage is never read), and discarded
 * tabs have no script running to answer. `patterns` narrows it to one site
 * (the self-test reads one provider at a time).
 */
export async function askPageReadersToReadNow(
  tabs: PageReaderTabsApi,
  timeoutMs: number = PAGE_READ_TIMEOUT_MS,
  patterns: readonly PageReaderPattern[] = PAGE_READER_TAB_PATTERNS,
): Promise<PageReadSummary> {
  const found = await Promise.all(
    patterns.map(async (pattern) => {
      try {
        return { pattern, tabs: await tabs.query({ url: pattern }) };
      } catch (err) {
        return { pattern, tabs: [] as PageReaderTab[], error: errorLabel(err) };
      }
    }),
  );
  const queries: PageReaderQuery[] = found.map(({ pattern, tabs: t, error }) =>
    error === undefined ? { pattern, found: t.length } : { pattern, found: 0, error },
  );
  const skipped: PageReaderTabResult[] = [];
  const asking: Promise<PageReaderTabResult>[] = [];
  for (const { pattern, tabs: t } of found) {
    for (const tab of t) {
      const reason = skipReason(tab);
      if (reason !== null) skipped.push({ pattern, tabId: tab.id ?? null, result: 'skipped', reason });
      else asking.push(askTab(tabs, pattern, tab.id as number, timeoutMs));
    }
  }
  const asked = await Promise.all(asking);
  return {
    asked: asked.length,
    answered: asked.filter((r) => r.result === 'answered').length,
    queries,
    tabs: [...asked, ...skipped],
  };
}

// ── Self-test lines (pure; only logged by --diagnostics builds) ─────────────

function siteOf(pattern: PageReaderPattern): string {
  return pattern.replace(/^https:\/\//, '').replace(/\/\*$/, '');
}

/** `consent yes, main answered, read http-400, relay skipped`. */
export function describeOutcome(outcome: PageReadOutcome | null): string {
  if (!outcome) return 'answered without an outcome (older content script?)';
  const parts = [`consent ${outcome.consent === null ? '?' : outcome.consent ? 'yes' : 'no'}`];
  if (outcome.mainWorld) parts.push(`main ${outcome.mainWorld}`);
  parts.push(`read ${outcome.read}${outcome.error ? ` (${outcome.error})` : ''}`);
  parts.push(`relay ${outcome.relay}${outcome.relayError ? ` (${outcome.relayError})` : ''}`);
  return parts.join(', ');
}

export function describeTabResult(r: PageReaderTabResult): string {
  const head = `tab ${r.tabId ?? '?'}`;
  if (r.result === 'answered') return `${head}: ${describeOutcome(r.outcome)}`;
  if (r.result === 'timeout') return `${head}: timeout`;
  if (r.result === 'send-failed') return `${head}: send-failed: ${r.error}`;
  return `${head}: skipped (${r.reason})`;
}

/** `gemini.google.com: query 1 tab; tab 12: consent yes, … | suno.com: query 0 tabs`. */
export function describePageReads(summary: PageReadSummary): string {
  return summary.queries
    .map((q) => {
      const query = q.error !== undefined ? `query threw ${q.error}` : `query ${q.found} tab${q.found === 1 ? '' : 's'}`;
      const tabs = summary.tabs.filter((t) => t.pattern === q.pattern).map(describeTabResult);
      return [`${siteOf(q.pattern)}: ${query}`, ...tabs].join('; ');
    })
    .join(' | ');
}
