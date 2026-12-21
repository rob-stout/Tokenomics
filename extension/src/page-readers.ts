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
import { SAFARI_BUILD } from './site-access';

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
  /^(ok|gated|no-tokens|no-consent|no-token|network-error|timeout|no-rpc-entry|parse-empty|bad-shape|script-error|wrong-site|cannot-run|no-access|rate-limited|none|http-\d{3})$/;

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
    const first = withoutUrls(err.message.split('\n')[0] ?? '').slice(0, 120);
    return first ? `${err.name}: ${first}` : err.name;
  }
  return typeof err === 'string' ? withoutUrls(err).slice(0, 120) : 'unknown error';
}

/**
 * A browser error can name the page it refused (a sign-in URL with its query,
 * say): any URL-like part is dropped before a label reaches a trace or log.
 */
export function withoutUrls(text: string): string {
  return text
    .replace(/\b[a-z][\w+.-]*:\/\/\S*/gi, '<url>')
    .replace(/\b(?:[\w-]+\.)+[a-z]{2,}(?:\/\S*|\?\S*)/gi, '<url>');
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

/**
 * How long re-attaching a silent tab may take. A Refresh then waits at most
 * ping (1 s, or 2.5 s for a background tab) + HEAL_TIMEOUT_MS +
 * PAGE_READ_TIMEOUT_MS (11.5 s at most) for a tab that needed repairing, and
 * ping + PAGE_READ_TIMEOUT_MS (8.5 s at most) for a live one.
 */
export const HEAL_TIMEOUT_MS = 3_000;

/**
 * How long a live copy has to answer "are you there?". It answers at once,
 * without reading, so a second is plenty; a tab that doesn't is repaired.
 */
export const PING_TIMEOUT_MS = 1_000;

/**
 * A tab in the background (not active, not playing sound) can be throttled
 * hard (Safari), so its copy gets longer to answer before it is taken for
 * missing.
 */
export const BACKGROUND_PING_TIMEOUT_MS = 2_500;

/** How long the copy in `tab` has to answer a ping. Pure. */
export function pingTimeoutFor(tab: { active?: boolean; audible?: boolean }): number {
  return tab.active === true || tab.audible === true ? PING_TIMEOUT_MS : BACKGROUND_PING_TIMEOUT_MS;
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

// ── Content-script side ─────────────────────────────────────────────────────

/**
 * The `runtime.onMessage` listener for a page reader's content script. It
 * reacts to PAGE_READ_NOW only and never replies through the listener (it
 * returns undefined for every message, so it can't claim or race a reply it
 * doesn't own). The answer goes out as its own PAGE_READ_DONE message, and a
 * read that throws still answers, naming the error. A read that returns
 * null leaves the answer to another copy.
 */
export function pageReadListener(
  site: PageReadOutcome['site'],
  read: () => Promise<Omit<PageReadOutcome, 'site'> | null>,
  send: (done: PageReadDone | PageReaderPong) => Promise<unknown>,
  isCurrent: () => boolean = () => true,
): (message: unknown) => undefined {
  const answer = async (id: string): Promise<void> => {
    let outcome: PageReadOutcome;
    try {
      const result = await read();
      // null: another copy of this script in the page is doing this read and
      // answers for it (see suno-watch.ts), so this copy stays quiet.
      if (result === null) return;
      outcome = { ...result, site };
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
    // "Are you there?": answered at once, without reading, by the copy that
    // runs the page only, so the background repairs only a tab nobody runs.
    else if (isPageReaderPing(message) && isCurrent()) void send({ kind: 'PAGE_READER_PONG', id: message.id, site }).catch(() => undefined);
    return undefined;
  };
}

/** Background → page reader: is a live copy running this page? */
export interface PageReaderPing {
  kind: 'PAGE_READER_PING';
  id: string;
}

/** The live copy's answer, as its own runtime message (status only). */
export interface PageReaderPong {
  kind: 'PAGE_READER_PONG';
  id: string;
  site: PageReadOutcome['site'];
}

export function isPageReaderPing(message: unknown): message is PageReaderPing {
  const m = message as { kind?: unknown; id?: unknown } | null | undefined;
  return m?.kind === 'PAGE_READER_PING' && typeof m.id === 'string';
}

/**
 * Page readers run in the top frame only (manifest `all_frames` is off). A
 * copy in a sub-frame (a browser that injects there anyway, or a re-attach)
 * must stay idle: it can't see the page's MAIN-world script.
 */
export function isTopFrame(win: { top: unknown }): boolean {
  return win.top === win;
}

/**
 * Whether a page reader may start here: the top frame of its own site. A
 * re-attach injects into a tab by id, and the tab can navigate between the
 * query and the injection.
 */
export function mayStartPageReader(win: { top: unknown; location: { hostname: string } }, host: string): boolean {
  return isTopFrame(win) && win.location.hostname === host;
}

/**
 * Diagnostics builds only: what a content-script copy did when it started or
 * stopped, so copies per tab can be counted in the log (see page-copy.ts).
 */
export interface PageReaderStatus {
  kind: 'PAGE_READER_STATUS';
  site: PageReadOutcome['site'];
  copy: string;
  status: 'started' | 'took over' | 'retired';
}

// ── Background side ─────────────────────────────────────────────────────────

/** Tabs of the page-reader sites (match the manifest's content_scripts). */
export const PAGE_READER_TAB_PATTERNS = ['https://gemini.google.com/*', 'https://suno.com/*'] as const;
export type PageReaderPattern = (typeof PAGE_READER_TAB_PATTERNS)[number];

export interface PageReaderTab {
  id?: number;
  incognito?: boolean;
  discarded?: boolean;
  /** Present only for tabs the extension has access to. */
  url?: string;
  /** `loading` / `complete` where the browser reports it. */
  status?: string;
  /** Chrome: a tab the browser has frozen runs no script until it thaws. */
  frozen?: boolean;
  /** The tab shown in its window / playing sound: not throttled (pingTimeoutFor). */
  active?: boolean;
  audible?: boolean;
  /** When the tab was last used (ms), to pick which silent tab to read. */
  lastAccessed?: number;
}

export interface PageReaderTabsApi {
  /** `{ url }` for one site, `{}` for every tab (the fallback below). */
  query(query: { url?: string }): Promise<PageReaderTab[]>;
  /** Delivery only: its reply is ignored (see the file comment). */
  sendMessage(tabId: number, message: PageReadRequest | PageReaderPing): Promise<unknown>;
}

/**
 * Pending "read now" asks, settled by the PAGE_READ_DONE messages the
 * background receives. Keyed on tab id + request id, so an answer from
 * another tab, or a late one for an ask that already timed out, is ignored.
 */
export interface PageReadWaiters {
  /**
   * Resolves with the outcome, or null after `timeoutMs`. `pattern`: the site
   * asked. `kind`: a read ask (default) or a liveness ping.
   */
  wait(tabId: number, id: string, timeoutMs: number, pattern: string, kind?: 'read' | 'ping'): Promise<PageReadOutcome | null>;
  /**
   * Settles the matching ask, only from the site that was asked when the
   * sender's URL is known (`senderUrl`: the frame's, else the tab's). Safari
   * may leave both out; the random per-ask id and the tab id still have to
   * match. Returns `settled` or why the answer was ignored.
   */
  settle(
    tabId: number | undefined,
    senderUrl: string | undefined,
    done: { id?: unknown; outcome?: unknown },
  ): 'settled' | 'unknown-id' | 'wrong-site';
  /** Gives up on an ask (its send failed). */
  cancel(tabId: number, id: string): void;
  /** Whether a "read now" (not a ping) sent to this tab is still waiting for its answer. */
  waitingOn(tabId: number): boolean;
}

/**
 * Settles a liveness ping (askTab) from the copy's PAGE_READER_PONG. A ping
 * shares the read-now waiters: same tab + random id + site matching.
 */
export function settlePong(
  waiters: PageReadWaiters,
  tabId: number | undefined,
  senderUrl: string | undefined,
  pong: { id?: unknown; site?: unknown },
): ReturnType<PageReadWaiters['settle']> {
  const site = pong.site === 'suno' ? 'suno' : 'gemini';
  return waiters.settle(tabId, senderUrl, { id: pong.id, outcome: { site, consent: null, read: 'none', relay: 'skipped' } });
}

function hostOfPattern(pattern: string): string {
  return pattern.replace(/^https:\/\//, '').replace(/\/.*$/, '');
}

function hostOfUrl(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? '');
    return u.protocol === 'https:' ? u.hostname : null;
  } catch {
    return null;
  }
}

export function createPageReadWaiters(): PageReadWaiters {
  const pending = new Map<
    string,
    { resolve: (o: PageReadOutcome | null) => void; timer: ReturnType<typeof setTimeout>; host: string; kind: 'read' | 'ping' }
  >();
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
    wait(tabId, id, timeoutMs, pattern, kind = 'read') {
      const key = keyOf(tabId, id);
      return new Promise((resolve) => {
        const timer = setTimeout(() => finish(key, null), timeoutMs);
        pending.set(key, { resolve, timer, host: hostOfPattern(pattern), kind });
      });
    },
    settle(tabId, senderUrl, done) {
      if (typeof tabId !== 'number' || typeof done.id !== 'string') return 'unknown-id';
      const key = keyOf(tabId, done.id);
      const entry = pending.get(key);
      if (!entry) return 'unknown-id';
      if (senderUrl !== undefined && hostOfUrl(senderUrl) !== entry.host) return 'wrong-site';
      finish(key, sanitizeOutcome(done.outcome));
      return 'settled';
    },
    cancel(tabId, id) {
      finish(keyOf(tabId, id), null);
    },
    waitingOn(tabId) {
      // A ping is answered without reading: a reading that arrives meanwhile
      // came from the tab's own timer, not from an ask.
      const prefix = `${tabId}:`;
      for (const [key, entry] of pending) if (entry.kind === 'read' && key.startsWith(prefix)) return true;
      return false;
    },
  };
}

/** One `tabs.query` per pattern: how many tabs it returned, or why it threw. */
export interface PageReaderQuery {
  pattern: PageReaderPattern;
  found: number;
  error?: string;
  /**
   * Set when the URL query came back empty and every tab was listed instead:
   * how many tabs there were, and how many had a `url` (Safari leaves it out
   * for sites without access). `found` then counts the matches among them.
   */
  fallback?: { total: number; withUrl: number };
}

/**
 * The open tabs of one site. Safari's `tabs.query({ url })` has come back
 * empty for a site with an open tab (seen live, 2026-12-21: 0, then 1, then
 * 0 again a minute apart), so an empty answer is checked against every tab's
 * own `url`. Never rejects.
 */
/**
 * Private-window tabs are left out before anything counts them: their usage
 * is never read, and no count, step or log line may say one is open (as
 * orderSiteTabs does for the cookie readers).
 */
function notPrivate(tabs: readonly PageReaderTab[]): PageReaderTab[] {
  return tabs.filter((t) => !isPrivateTab(t));
}

/**
 * Private (incognito) windows are never read. Chrome and Edge always report
 * `incognito` on a tab (a required field of tabs.Tab), so there a tab without
 * it counts as private. Safari: not yet confirmed live that every listed tab
 * carries it (the self-test counts the flags: `tabs.incognito`), and if it
 * didn't, failing closed would stop every in-tab read; until confirmed only
 * `true` counts there. One rule for every page-reader path.
 */
export function isPrivateTab(tab: { incognito?: boolean }): boolean {
  return SAFARI_BUILD ? tab.incognito === true : tab.incognito !== false;
}

export async function findSiteTabs(
  tabs: PageReaderTabsApi,
  pattern: PageReaderPattern,
): Promise<{ tabs: PageReaderTab[]; query: PageReaderQuery }> {
  let byUrl: PageReaderTab[] = [];
  let error: string | undefined;
  try {
    byUrl = notPrivate(await tabs.query({ url: pattern }));
  } catch (err) {
    error = errorLabel(err);
  }
  // The fallback is for Safari's empty answers; Chrome and Edge answer reliably.
  if (byUrl.length > 0 || (!SAFARI_BUILD && error === undefined)) return { tabs: byUrl, query: { pattern, found: byUrl.length } };
  try {
    const all = notPrivate(await tabs.query({}));
    const host = hostOfPattern(pattern);
    const matching = all.filter((t) => hostOfUrl(t.url) === host);
    const query: PageReaderQuery = {
      pattern,
      found: matching.length,
      fallback: { total: all.length, withUrl: all.filter((t) => typeof t.url === 'string').length },
    };
    if (error !== undefined) query.error = error;
    return { tabs: matching, query };
  } catch (err) {
    return { tabs: [], query: { pattern, found: 0, error: error ?? errorLabel(err) } };
  }
}

/**
 * A tab that didn't answer had its scripts injected again (`heal`): how the
 * first ask ended, and whether the injection worked. The result is then the
 * second ask's (or the first's, if injecting failed).
 */
export interface ReattachNote {
  before: string;
  /** Which of the site's scripts went in. */
  attached: 'all' | 'some' | 'none';
  /** What was injected, or why nothing was (`no access`). */
  detail: string;
}

type AskResult =
  | { result: 'answered'; outcome: PageReadOutcome }
  | { result: 'timeout' }
  | { result: 'send-failed'; error: string };

export type PageReaderTabResult =
  /**
   * `ping`: a live copy answered the liveness ping first (repair-capable
   * builds). `via: 'one-shot'`: no live copy answered, so the background read
   * the tab itself (one-shot.ts); the outcome's `read` is that read's word
   * and `relay` whether its reading was stored.
   */
  | ({
      pattern: PageReaderPattern;
      tabId: number;
      reattach?: ReattachNote;
      ping?: 'answered';
      via?: 'one-shot';
      /** A silent tab not read itself: the site's one-shot read went through this other tab. */
      oneShotBy?: number;
      /** Internal, between askTab and runOneShots; never in a returned summary. */
      awaitingOneShot?: PageReaderTab & { id: number };
    } & AskResult)
  | { pattern: PageReaderPattern; tabId: number | null; result: 'skipped'; reason: 'discarded' | 'no-id' };

/**
 * Reads a tab once without its content scripts (the background's
 * executeScript, result as the return value) and stores the reading. Never
 * rejects. `read`: a status word; `relay`: `ok` when a reading was stored.
 */
export type PageReaderOneShot = (
  pattern: PageReaderPattern,
  tab: PageReaderTab & { id: number },
) => Promise<{ read: string; relay: RelayResult; detail?: string }>;

/** How long a one-shot read may take (the in-page request has a bit less). */
export const ONE_SHOT_TIMEOUT_MS = 6_000;

/** Injects a page reader's scripts into one tab again. Never rejects. */
export type PageReaderHeal = (
  pattern: PageReaderPattern,
  tabId: number,
) => Promise<{ attached: 'all' | 'some' | 'none'; detail: string }>;

export interface AskOptions {
  timeoutMs?: number;
  patterns?: readonly PageReaderPattern[];
  newId?: () => string;
  /**
   * Safari: re-attach a tab that timed out or had no listener, then ask once
   * more (another `timeoutMs` at most). Absent on Chrome and Edge.
   */
  heal?: PageReaderHeal;
  /**
   * Reads a tab whose copy doesn't answer, from the background (one-shot.ts):
   * after the repair (Chrome, Edge) or instead of it (`injectWatchers:
   * false`, Safari, where an injected copy can't reach the background).
   */
  oneShot?: PageReaderOneShot;
  /** Whether a silent tab gets its content scripts injected (default true). */
  injectWatchers?: boolean;
  /** Longer limits for the first minute after an install or update (Safari is slow then). */
  healTimeoutMs?: number;
  oneShotTimeoutMs?: number;
}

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

async function askOnce(
  tabs: PageReaderTabsApi,
  waiters: PageReadWaiters,
  pattern: PageReaderPattern,
  tabId: number,
  timeoutMs: number,
  newId: () => string,
): Promise<AskResult> {
  const id = newId();
  // Waiting before sending: the answer can arrive before sendMessage settles.
  const answer = waiters.wait(tabId, id, timeoutMs, pattern);
  try {
    await withTimeout('page read', timeoutMs, () => tabs.sendMessage(tabId, { kind: 'PAGE_READ_NOW', id }));
  } catch (err) {
    // A send that only timed out may still have been delivered: keep waiting.
    if (!(err instanceof TimeoutError)) {
      waiters.cancel(tabId, id);
      return { result: 'send-failed', error: errorLabel(err) };
    }
  }
  const outcome = await answer;
  return outcome ? { result: 'answered', outcome } : { result: 'timeout' };
}

function describeAsk(r: AskResult): string {
  if (r.result === 'answered') return describeOutcome(r.outcome);
  if (r.result === 'timeout') return 'timeout';
  return `send-failed: ${r.error}`;
}

type PingResult = { alive: true } | { alive: false; before: string; sendError?: string };

/** "Are you there?": answered at once, without reading, only by a live copy. */
async function pingOnce(
  tabs: PageReaderTabsApi,
  waiters: PageReadWaiters,
  pattern: PageReaderPattern,
  tabId: number,
  newId: () => string,
  timeoutMs: number,
): Promise<PingResult> {
  const id = newId();
  const answer = waiters.wait(tabId, id, timeoutMs, pattern, 'ping');
  try {
    await withTimeout('ping', timeoutMs, () => tabs.sendMessage(tabId, { kind: 'PAGE_READER_PING', id }));
  } catch (err) {
    if (!(err instanceof TimeoutError)) {
      // Chrome: an orphaned tab has no receiver and says so at once.
      waiters.cancel(tabId, id);
      const sendError = errorLabel(err);
      return { alive: false, before: `send-failed: ${sendError}`, sendError };
    }
  }
  return (await answer) ? { alive: true } : { alive: false, before: 'no ping answer' };
}

/** Why a silent tab is left alone: it isn't running scripts to repair. */
function repairBlocked(tab: PageReaderTab): string | null {
  // Restored at launch but never loaded, or still loading: injecting would
  // not help, and a repair must never force a tab to load.
  if (tab.status !== undefined && tab.status !== 'complete') return 'tab not loaded';
  if (tab.frozen === true) return 'tab frozen';
  return null;
}

async function askTab(
  tabs: PageReaderTabsApi,
  waiters: PageReadWaiters,
  pattern: PageReaderPattern,
  tab: PageReaderTab & { id: number },
  options: AskOptions & { timeoutMs: number; newId: () => string },
): Promise<PageReaderTabResult> {
  const { timeoutMs, newId, heal, oneShot, injectWatchers = true } = options;
  const tabId = tab.id;
  if (!heal && !oneShot) return { pattern, tabId, ...(await askOnce(tabs, waiters, pattern, tabId, timeoutMs, newId)) };
  // A live copy answers the ping at once; only a tab with no live copy (its
  // copy is missing or cut off by an extension reload or update) is
  // repaired. A live but slow one just gets its read's full time.
  const ping = await pingOnce(tabs, waiters, pattern, tabId, newId, pingTimeoutFor(tab));
  if (ping.alive) return { pattern, tabId, ping: 'answered', ...(await askOnce(tabs, waiters, pattern, tabId, timeoutMs, newId)) };
  const silent: AskResult = ping.sendError !== undefined ? { result: 'send-failed', error: ping.sendError } : { result: 'timeout' };
  const blocked = repairBlocked(tab);
  if (blocked) return { pattern, tabId, ...silent, reattach: { before: ping.before, attached: 'none', detail: blocked } };
  let reattach: ReattachNote | undefined;
  let last: AskResult = silent;
  if (heal && injectWatchers) {
    const healed = await withTimeout('re-attach', options.healTimeoutMs ?? HEAL_TIMEOUT_MS, () => heal(pattern, tabId)).catch(
      (err: unknown): Awaited<ReturnType<PageReaderHeal>> => ({ attached: 'none', detail: errorLabel(err) }),
    );
    reattach = { before: ping.before, attached: healed.attached, detail: healed.detail };
    if (healed.attached !== 'none') {
      // A partial injection (e.g. only the relay went in) is still worth asking.
      last = await askOnce(tabs, waiters, pattern, tabId, timeoutMs, newId);
      if (last.result === 'answered' || !oneShot) return { pattern, tabId, ...last, reattach };
    } else if (!oneShot) {
      return { pattern, tabId, ...silent, reattach };
    }
  }
  if (!oneShot) return { pattern, tabId, ...last, ...(reattach ? { reattach } : {}) };
  // No copy answers: this tab is a candidate for the site's one-shot read,
  // which runs once per site after every tab has been asked (runOneShots).
  return {
    pattern,
    tabId,
    ...last,
    reattach: reattach ?? { before: ping.before, attached: 'none', detail: 'not injected' },
    awaitingOneShot: tab,
  };
}

/** One-shot tries per site and round, across its silent tabs. */
export const ONE_SHOT_TRIES_PER_SITE = 2;

/**
 * One-shot words that say something about the TAB (another tab of the site
 * may be signed in, or able to run scripts), so the next silent tab is
 * tried. Anything else (no consent, no access, a backoff, the network) would
 * be the same in every tab.
 */
const TAB_SPECIFIC_ONE_SHOT = /^(no-token|no-tokens|cannot-run|wrong-site|bad-shape|parse-empty|no-rpc-entry|http-40[13])$/;

/** Silent tabs in the order to read them: the one in view first, then the most recently used. */
function oneShotOrder(a: PageReaderTab, b: PageReaderTab): number {
  const score = (t: PageReaderTab) => (t.active === true ? 1 : 0);
  return score(b) - score(a) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0) || (b.id ?? 0) - (a.id ?? 0);
}

/** A one-shot's error label, safe for a log line (no URL, capped). */
function shotDetail(detail: string | undefined): string | undefined {
  return detail === undefined ? undefined : safeLabel(withoutUrls(detail));
}

/**
 * Reads each site with silent tabs ONCE per round (three orphaned Gemini
 * tabs are one request, and tabs signed into different accounts don't take
 * turns), trying the next silent tab only when the failure was that tab's
 * own, at most ONE_SHOT_TRIES_PER_SITE times. The other silent tabs say
 * which tab was read instead.
 */
async function runOneShots(results: PageReaderTabResult[], options: AskOptions): Promise<PageReaderTabResult[]> {
  const oneShot = options.oneShot;
  if (!oneShot) return results;
  const out = [...results];
  for (const pattern of new Set(out.map((r) => r.pattern))) {
    const candidates = out
      .map((r, i) => ({ r, i }))
      .filter((c): c is { r: PageReaderTabResult & { awaitingOneShot: PageReaderTab & { id: number } }; i: number } =>
        c.r.pattern === pattern && 'awaitingOneShot' in c.r && c.r.awaitingOneShot !== undefined,
      )
      .sort((a, b) => oneShotOrder(a.r.awaitingOneShot, b.r.awaitingOneShot));
    let readBy: number | undefined;
    for (const [tries, { r, i }] of candidates.entries()) {
      if (readBy !== undefined || tries >= ONE_SHOT_TRIES_PER_SITE) {
        out[i] = { ...strip(r), ...(readBy !== undefined ? { oneShotBy: readBy } : {}) };
        continue;
      }
      const tab = r.awaitingOneShot;
      const shot = await withTimeout('one-shot read', options.oneShotTimeoutMs ?? ONE_SHOT_TIMEOUT_MS, () => oneShot(pattern, tab)).catch(
        (err: unknown) => ({ read: err instanceof TimeoutError ? 'timeout' : 'cannot-run', relay: 'skipped' as const, detail: errorLabel(err) }),
      );
      const site: PageReadOutcome['site'] = pattern === 'https://suno.com/*' ? 'suno' : 'gemini';
      const read = allowedReadWord(shot.read);
      const outcome: PageReadOutcome = { site, consent: read !== 'no-consent', read, relay: shot.relay };
      const detail = shotDetail(shot.detail);
      if (detail) outcome.error = detail;
      const reattach = r.result !== 'skipped' ? r.reattach : undefined;
      out[i] = { pattern, tabId: tab.id, result: 'answered', outcome, via: 'one-shot', ...(reattach ? { reattach } : {}) };
      // Read (or a reason every tab shares): the other silent tabs wait for the next round.
      if (read === 'ok' || !TAB_SPECIFIC_ONE_SHOT.test(read)) readBy = tab.id;
    }
  }
  return out;
}

/** The result without the internal one-shot marker. */
function strip(r: PageReaderTabResult): PageReaderTabResult {
  if (!('awaitingOneShot' in r)) return r;
  const { awaitingOneShot: _tab, ...rest } = r as PageReaderTabResult & { awaitingOneShot?: unknown };
  return rest as PageReaderTabResult;
}

function skipReason(tab: PageReaderTab): 'discarded' | 'no-id' | null {
  if (tab.discarded === true) return 'discarded';
  if (typeof tab.id !== 'number') return 'no-id';
  return null;
}

/**
 * Asks every open page-reader tab to read now and resolves when all have
 * answered or timed out. Never rejects: a dead tab is not a failed refresh.
 * Private windows are never seen (findSiteTabs leaves them out), and discarded
 * tabs have no script running to answer. `patterns` narrows it to one site
 * (the self-test reads one provider at a time).
 */
export async function askPageReadersToReadNow(
  tabs: PageReaderTabsApi,
  waiters: PageReadWaiters,
  options: AskOptions = {},
): Promise<PageReadSummary> {
  const { timeoutMs = PAGE_READ_TIMEOUT_MS, patterns = PAGE_READER_TAB_PATTERNS, newId = randomId } = options;
  const found = await Promise.all(
    patterns.map(async (pattern) => ({ pattern, ...(await findSiteTabs(tabs, pattern)) })),
  );
  const queries: PageReaderQuery[] = found.map((f) => f.query);
  const skipped: PageReaderTabResult[] = [];
  const asking: Promise<PageReaderTabResult>[] = [];
  for (const { pattern, tabs: t } of found) {
    for (const tab of t) {
      const reason = skipReason(tab);
      if (reason !== null) skipped.push({ pattern, tabId: tab.id ?? null, result: 'skipped', reason });
      else asking.push(askTab(tabs, waiters, pattern, tab as PageReaderTab & { id: number }, { ...options, timeoutMs, newId }));
    }
  }
  const asked = await runOneShots(await Promise.all(asking), options);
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
  if (r.result === 'skipped') return `${head}: skipped (${r.reason})`;
  if (r.oneShotBy !== undefined) return `${head}: ${r.reattach?.before ?? 'no answer'}; read through tab ${r.oneShotBy}`;
  if (r.via === 'one-shot' && r.result === 'answered') {
    const injected = r.reattach && r.reattach.detail !== 'not injected' ? `; reattach ${r.reattach.attached} (${r.reattach.detail})` : '';
    const stored = r.outcome.relay === 'ok' ? 'stored' : 'not stored';
    const why = r.outcome.error ? ` (${r.outcome.error})` : '';
    return `${head}: ${r.reattach?.before ?? 'no answer'}${injected}; one-shot read ${r.outcome.read}${why}, ${stored}`;
  }
  if (!r.reattach) return `${head}: ${describeAsk(r)}`;
  const verdict = { all: 'reattached', some: 'partly reattached', none: 'reattach failed' }[r.reattach.attached];
  const note = `${r.reattach.before}; ${verdict} (${r.reattach.detail})`;
  return r.reattach.attached === 'none' ? `${head}: ${note}` : `${head}: ${note}, then: ${describeAsk(r)}`;
}

/** `gemini.google.com: query 1 tab; tab 12: consent yes, … | suno.com: query 0 tabs`. */
export function describePageReads(summary: PageReadSummary): string {
  return summary.queries
    .map((q) => {
      const tabs = summary.tabs.filter((t) => t.pattern === q.pattern).map(describeTabResult);
      let query = `query ${q.found} tab${q.found === 1 ? '' : 's'}`;
      if (q.fallback) {
        const by = q.error !== undefined ? `query threw ${q.error}` : 'url query 0';
        query = `${by}; all tabs ${q.fallback.total}, ${q.fallback.withUrl} with url, ${q.found} on the site`;
      } else if (q.error !== undefined) {
        query = `query threw ${q.error}`;
      }
      return [`${siteOf(q.pattern)}: ${query}`, ...tabs].join('; ');
    })
    .join(' | ');
}
