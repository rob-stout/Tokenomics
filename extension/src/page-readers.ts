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
 * The answer travels as its own message (content script → background
 * `runtime.sendMessage`, matched on tab id + request id), not as the reply to
 * `tabs.sendMessage`: in Safari the Gemini tab's reply came back as a bare
 * `undefined` within 2 ms although its relay worked. A tab with more than one
 * extension context (Gemini also hosts a MAIN-world script) can answer with
 * an empty reply first, and the first reply wins.
 *
 * Each hop reports how it ended as a small status (enums and HTTP status
 * numbers only: never a body, token, URL or account data), so the self-test
 * build can log why a read did or didn't land. Every failure here is
 * otherwise silent by design.
 *
 * Pure apart from the APIs passed in, so it can be tested. Imported by
 * content scripts too, so it must not import the browser polyfill.
 */

import { TimeoutError, withTimeout } from './timeout';

// ── Messages and outcomes ───────────────────────────────────────────────────

/** Background → page reader's ISOLATED content script: read now. */
export interface PageReadRequest {
  kind: 'PAGE_READ_NOW';
  /** Echoed in PAGE_READ_DONE, so the background knows which ask it answers. */
  id: string;
}

/**
 * How the in-page read went. Gemini: `ok | gated | no-tokens | http-<status> |
 * network-error | no-rpc-entry | parse-empty | script-error`. Suno: `ok |
 * no-consent | no-token | http-<status> | network-error | timeout |
 * script-error`. `none` when no read ran (no consent, or the MAIN-world
 * script never answered); `invalid` for anything not on that list.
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

/**
 * Content script → background, as its own runtime message, once its read
 * (if any) has reached the background.
 */
export interface PageReadDone {
  kind: 'PAGE_READ_DONE';
  id: string;
  outcome: PageReadOutcome;
}

export function isPageReadRequest(message: unknown): message is PageReadRequest {
  const m = message as { kind?: unknown; id?: unknown } | null | undefined;
  return m?.kind === 'PAGE_READ_NOW' && typeof m.id === 'string';
}

/** The status words a read may report. */
const READ_WORD =
  /^(ok|gated|no-tokens|no-consent|no-token|network-error|timeout|no-rpc-entry|parse-empty|script-error|none|http-\d{3})$/;

/**
 * A read word from a message, or `invalid`. The MAIN-world half posts it
 * through the page's window, where the page itself could post anything, so
 * only known words ever reach a log line.
 */
export function allowedReadWord(value: unknown): string {
  return typeof value === 'string' && READ_WORD.test(value) ? value : 'invalid';
}

const RELAY_WORDS: readonly RelayResult[] = ['ok', 'failed', 'timeout', 'skipped'];

/** Error labels keep to plain characters and a cap. */
function safeLabel(value: unknown): string | undefined {
  return typeof value === 'string' ? value.replace(/[^\w .:()'/-]/g, '').slice(0, 120) || undefined : undefined;
}

/** Rebuilds an outcome from a message's fields, keeping only known words and capped labels. */
export function sanitizeOutcome(raw: unknown): PageReadOutcome {
  const o = (raw ?? {}) as Partial<Record<keyof PageReadOutcome, unknown>>;
  const outcome: PageReadOutcome = {
    site: o.site === 'suno' ? 'suno' : 'gemini',
    consent: typeof o.consent === 'boolean' ? o.consent : null,
    read: allowedReadWord(o.read),
    relay: RELAY_WORDS.includes(o.relay as RelayResult) ? (o.relay as RelayResult) : 'skipped',
  };
  if (o.mainWorld === 'answered' || o.mainWorld === 'timeout' || o.mainWorld === 'not-asked') outcome.mainWorld = o.mainWorld;
  const relayError = safeLabel(o.relayError);
  if (relayError) outcome.relayError = relayError;
  const error = safeLabel(o.error);
  if (error) outcome.error = error;
  return outcome;
}

/** `Name: first message line`, capped. Error names and browser messages only. */
export function errorLabel(err: unknown): string {
  if (err instanceof Error || err instanceof DOMException) {
    const first = (err.message.split('\n')[0] ?? '').slice(0, 120);
    return first ? `${err.name}: ${first}` : err.name;
  }
  return typeof err === 'string' ? err.slice(0, 120) : 'unknown error';
}

// ── Time budgets ────────────────────────────────────────────────────────────

/**
 * How long Refresh waits for one tab. The in-page request normally takes
 * well under 2 s; a tab that is suspended or has no listener must not hold
 * the spinner.
 */
export const PAGE_READ_TIMEOUT_MS = 6_000;

/**
 * The content scripts' budgets, sized so a slow but successful read still
 * answers inside PAGE_READ_TIMEOUT_MS: the MAIN-world hop or the site fetch,
 * then the relay, then the answer itself.
 *
 * RELAY_TIMEOUT_MS bounds every relay, so a message Safari never answers
 * can't leave Suno's shared in-flight read waiting for ever.
 */
export const MAIN_HOP_TIMEOUT_MS = 3_000;
export const SITE_FETCH_TIMEOUT_MS = 3_000;
export const RELAY_TIMEOUT_MS = 2_000;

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

// ── Content-script side ─────────────────────────────────────────────────────

/**
 * The `runtime.onMessage` listener for a page reader's content script. It
 * reacts to PAGE_READ_NOW only and never replies through the listener (it
 * returns undefined for every message, so it can't claim or race a reply it
 * doesn't own). The answer goes out as its own PAGE_READ_DONE message, and a
 * read that throws still answers, naming the error.
 */
export function pageReadListener(
  site: PageReadOutcome['site'],
  read: () => Promise<Omit<PageReadOutcome, 'site'>>,
  send: (done: PageReadDone) => Promise<unknown>,
): (message: unknown) => undefined {
  const answer = async (id: string): Promise<void> => {
    let outcome: PageReadOutcome;
    try {
      outcome = { ...(await read()), site };
    } catch (err) {
      outcome = { site, consent: null, read: 'script-error', relay: 'skipped', error: errorLabel(err) };
    }
    try {
      await send({ kind: 'PAGE_READ_DONE', id, outcome });
    } catch {
      // The background stopped waiting or went away: it reports a timeout.
    }
  };
  return (message) => {
    if (isPageReadRequest(message)) void answer(message.id);
    return undefined;
  };
}

/**
 * Page readers run in the top frame only (manifest `all_frames` is off). A
 * copy in a sub-frame (a browser that injects there anyway, or a re-attach)
 * must stay idle: it can't see the page's MAIN-world script.
 */
export function isTopFrame(win: { top: unknown }): boolean {
  return win.top === win;
}

// ── Background side ─────────────────────────────────────────────────────────

/** Tabs of the page-reader sites (match the manifest's content_scripts). */
export const PAGE_READER_TAB_PATTERNS = ['https://gemini.google.com/*', 'https://suno.com/*'] as const;
export type PageReaderPattern = (typeof PAGE_READER_TAB_PATTERNS)[number];

export interface PageReaderTab {
  id?: number;
  incognito?: boolean;
  discarded?: boolean;
}

export interface PageReaderTabsApi {
  query(query: { url: string }): Promise<PageReaderTab[]>;
  /** Delivery only: its reply is ignored (see the file comment). */
  sendMessage(tabId: number, message: PageReadRequest): Promise<unknown>;
}

/**
 * Pending "read now" asks, settled by the PAGE_READ_DONE messages the
 * background receives. Keyed on tab id + request id, so an answer from
 * another tab, or a late one for an ask that already timed out, is ignored.
 */
export interface PageReadWaiters {
  /** Resolves with the outcome, or null after `timeoutMs`. */
  wait(tabId: number, id: string, timeoutMs: number): Promise<PageReadOutcome | null>;
  /** Settles the matching ask. False when nothing was waiting for it. */
  settle(tabId: number | undefined, done: { id?: unknown; outcome?: unknown }): boolean;
  /** Gives up on an ask (its send failed). */
  cancel(tabId: number, id: string): void;
}

export function createPageReadWaiters(): PageReadWaiters {
  const pending = new Map<string, { resolve: (o: PageReadOutcome | null) => void; timer: ReturnType<typeof setTimeout> }>();
  const keyOf = (tabId: number, id: string) => `${tabId}:${id}`;
  const finish = (key: string, outcome: PageReadOutcome | null): boolean => {
    const entry = pending.get(key);
    if (!entry) return false;
    pending.delete(key);
    clearTimeout(entry.timer);
    entry.resolve(outcome);
    return true;
  };
  return {
    wait(tabId, id, timeoutMs) {
      const key = keyOf(tabId, id);
      return new Promise((resolve) => {
        const timer = setTimeout(() => finish(key, null), timeoutMs);
        pending.set(key, { resolve, timer });
      });
    },
    settle(tabId, done) {
      if (typeof tabId !== 'number' || typeof done.id !== 'string') return false;
      return finish(keyOf(tabId, done.id), sanitizeOutcome(done.outcome));
    },
    cancel(tabId, id) {
      finish(keyOf(tabId, id), null);
    },
  };
}

/** One `tabs.query` per pattern: how many tabs it returned, or why it threw. */
export interface PageReaderQuery {
  pattern: PageReaderPattern;
  found: number;
  error?: string;
}

export type PageReaderTabResult =
  | { pattern: PageReaderPattern; tabId: number; result: 'answered'; outcome: PageReadOutcome }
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

/** Correlates one ask with its answer; not a secret, so Math.random is enough. */
export function randomId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function askTab(
  tabs: PageReaderTabsApi,
  waiters: PageReadWaiters,
  pattern: PageReaderPattern,
  tabId: number,
  timeoutMs: number,
  newId: () => string,
): Promise<PageReaderTabResult> {
  const id = newId();
  // Waiting before sending: the answer can arrive before sendMessage settles.
  const answer = waiters.wait(tabId, id, timeoutMs);
  try {
    await withTimeout('page read', timeoutMs, () => tabs.sendMessage(tabId, { kind: 'PAGE_READ_NOW', id }));
  } catch (err) {
    // A send that only timed out may still have been delivered: keep waiting.
    if (!(err instanceof TimeoutError)) {
      waiters.cancel(tabId, id);
      return { pattern, tabId, result: 'send-failed', error: errorLabel(err) };
    }
  }
  const outcome = await answer;
  return outcome ? { pattern, tabId, result: 'answered', outcome } : { pattern, tabId, result: 'timeout' };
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
  waiters: PageReadWaiters,
  timeoutMs: number = PAGE_READ_TIMEOUT_MS,
  patterns: readonly PageReaderPattern[] = PAGE_READER_TAB_PATTERNS,
  newId: () => string = randomId,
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
      else asking.push(askTab(tabs, waiters, pattern, tab.id as number, timeoutMs, newId));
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
export function describeOutcome(outcome: PageReadOutcome): string {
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
