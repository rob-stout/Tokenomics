/**
 * Safari only: run a cookie reader's request inside an open tab of the site.
 *
 * Why: Safari sends the background's requests to claude.ai, chatgpt.com and
 * the other cookie sites without the user's sign-in cookie (measured live,
 * see docs/bug-audit/safari-api-host-permissions.md), so they always come
 * back signed out. The same request made from the site's own tab is a
 * same-origin request with the cookie. So the background injects one small
 * function into such a tab (scripting.executeScript, isolated world), which
 * makes the request and hands back status, content type and body.
 *
 * Threat model (also in the doc):
 * - Who can trigger it: only the extension's background, from a reader it
 *   was already going to run (consent is checked before any reader runs).
 *   No listener sits in the page waiting for requests, so neither the page
 *   nor other extensions can ask for one.
 * - What it can do: only requests on the allowlist in site-requests.ts
 *   (same origin as the tab, fixed paths, no query, fixed header names),
 *   checked in the background before injecting. The injected function also
 *   refuses to run if the tab has meanwhile navigated to another origin, and
 *   hands back nothing if the request was redirected to another origin.
 *   It never takes a URL or headers from the page.
 * - Isolated world: the page's own scripts can't see or patch the fetch the
 *   injected function uses, nor read what it returns.
 * - What comes back is the site's answer for the signed-in user, which the
 *   reader would have read from the background in Chrome anyway. Nothing is
 *   logged.
 *
 * Chrome and Edge never use this: their readers fetch from the background
 * as before (site-fetch.ts).
 */

import browser from 'webextension-polyfill';
import { withTimeout } from './timeout';
import { checkSiteRequest, SITE_REQUESTS, type CheckedRequest, type TabReadProvider } from './site-requests';

/** No tab of the site is open, so there is nothing to read through. */
export class NoSiteTabError extends Error {
  constructor(readonly provider: TabReadProvider) {
    super(`no open ${provider} tab to read through`);
    this.name = 'NoSiteTabError';
  }
}

/** The tab answered with something other than a response (navigated away, closed, script error). */
export class TabFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TabFetchError';
  }
}

/** What the injected function hands back. */
export type TabAnswer =
  | { status: number; contentType: string | null; bodyBase64: string }
  | { error: string };

// Time limits for the in-tab route. A tab that never answers (Safari busy,
// a page stuck loading) must fail the read like any other error, never hold
// up a poll or Refresh. A timeout is a failed read, never "signed out".
/** The "still on the site?" check: a few milliseconds when it works. */
export const TAB_CHECK_TIMEOUT_MS = 5_000;
/** The whole executeScript round trip for one request. */
export const TAB_REQUEST_TIMEOUT_MS = 20_000;
/** The site's own answer, inside the tab (aborted there, so it stops). */
export const IN_TAB_FETCH_TIMEOUT_MS = 15_000;

let limits = { check: TAB_CHECK_TIMEOUT_MS, request: TAB_REQUEST_TIMEOUT_MS, fetch: IN_TAB_FETCH_TIMEOUT_MS };

/** Tests shorten the limits so a stalled tab fails in milliseconds. */
export function setTabTimeoutsForTests(next: Partial<typeof limits> | null): void {
  limits = next
    ? { ...limits, ...next }
    : { check: TAB_CHECK_TIMEOUT_MS, request: TAB_REQUEST_TIMEOUT_MS, fetch: IN_TAB_FETCH_TIMEOUT_MS };
}

/**
 * Runs inside the tab (scripting.executeScript serializes it), so it must not
 * use anything from outside its own body. Uses AbortController + setTimeout
 * rather than AbortSignal.timeout, so nothing depends on the Safari version.
 */
async function requestInTab(req: CheckedRequest, timeoutMs: number): Promise<TabAnswer> {
  if (location.origin !== req.origin) return { error: 'the tab is on another site now' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const init: RequestInit = { method: req.method, headers: req.headers, credentials: 'include', signal: controller.signal };
  if (req.body) init.body = req.body.kind === 'text' ? req.body.value : new Uint8Array(req.body.value);
  try {
    const res = await fetch(req.origin + req.path, init);
    // Redirected to another host: hand back nothing from it.
    let finalOrigin: string | null = null;
    try {
      finalOrigin = new URL(res.url).origin;
    } catch {
      finalOrigin = null;
    }
    if (finalOrigin !== req.origin) return { error: 'the request was redirected to another site' };
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
    }
    return { status: res.status, contentType: res.headers.get('content-type'), bodyBase64: btoa(binary) };
  } catch (err) {
    if (controller.signal.aborted) return { error: `TimeoutError: the site did not answer within ${timeoutMs} ms` };
    const e = err as { name?: string; message?: string } | null;
    return { error: `${e?.name ?? 'Error'}: ${String(e?.message ?? '').slice(0, 120)}` };
  } finally {
    clearTimeout(timer);
  }
}

// ── Finding a tab ──────────────────────────────────────────

export interface TabLike {
  id?: number;
  url?: string;
  active?: boolean;
  status?: string;
  discarded?: boolean;
  lastAccessed?: number;
  incognito?: boolean;
}

/**
 * The site's tabs in the order to try them: loaded first, then the active
 * one, then the most recently used. Discarded tabs, other sites and private
 * windows are left out: a private session's usage must never be stored or
 * sent to the Mac.
 */
export function orderSiteTabs(tabs: readonly TabLike[], origin: string): number[] {
  const usable = tabs.filter(
    (t) =>
      typeof t.id === 'number' &&
      !t.discarded &&
      t.incognito !== true &&
      (t.url === undefined || t.url.startsWith(`${origin}/`)),
  );
  const score = (t: TabLike) => (t.status === 'complete' ? 2 : 0) + (t.active ? 1 : 0);
  usable.sort((a, b) => score(b) - score(a) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  return usable.map((t) => t.id as number);
}

/** The best tab to read through, or null. */
export function pickSiteTab(tabs: readonly TabLike[], origin: string): number | null {
  return orderSiteTabs(tabs, origin)[0] ?? null;
}

// ── Turning the answer back into a Response ────────────────

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

function decodeBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** The tab's answer as a Response, so readers parse it exactly as a fetch. */
export function answerToResponse(answer: unknown): Response {
  const a = answer as Partial<{ status: unknown; contentType: unknown; bodyBase64: unknown; error: unknown }> | null;
  if (!a || typeof a !== 'object') throw new TabFetchError('the tab returned nothing');
  if (typeof a.error === 'string') throw new TabFetchError(a.error);
  if (typeof a.status !== 'number' || a.status < 200 || a.status > 599 || typeof a.bodyBase64 !== 'string') {
    throw new TabFetchError('the tab returned an unexpected answer');
  }
  const headers = typeof a.contentType === 'string' ? { 'content-type': a.contentType } : undefined;
  const body = NULL_BODY_STATUSES.has(a.status) ? null : decodeBase64(a.bodyBase64);
  return new Response(body, { status: a.status, headers });
}

// ── The transport ──────────────────────────────────────────

type InjectedFunc = ((req: CheckedRequest, timeoutMs: number) => Promise<TabAnswer>) | ((origin: string) => boolean);

interface ScriptingLike {
  executeScript(details: {
    target: { tabId: number };
    world?: 'ISOLATED' | 'MAIN';
    func: InjectedFunc;
    args: unknown[];
  }): Promise<{ result?: unknown }[]>;
}

function scripting(): ScriptingLike {
  const api = (browser as unknown as { scripting?: ScriptingLike }).scripting;
  if (!api) throw new TabFetchError('scripting API not available');
  return api;
}

/**
 * What one read did, for the self-test (diagnostics builds print it). Only
 * counts, tab positions, fixed paths (ids replaced) and status codes.
 */
export interface TabTrace {
  /** Open tabs of the site. */
  tabs: number;
  /** Position (in try order) of the tab used, or null. */
  used: number | null;
  /** Why tabs before it (or all of them) couldn't run the script. */
  refused: string[];
  /** `GET /api/organizations 200`, one per request. */
  requests: string[];
}

const traces = new Map<TabReadProvider, TabTrace>();

/** The last read's trace for `provider` (this background start only). */
export function lastTabTrace(provider: TabReadProvider): TabTrace | null {
  return traces.get(provider) ?? null;
}

/** The path as the self-test prints it: ids replaced, nothing else. */
export function tracePath(path: string): string {
  return path.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '{id}');
}

/** Runs in the tab: can this tab run our script, and is it still on the site? */
function stillOnSite(origin: string): boolean {
  return location.origin === origin;
}

function shortError(err: unknown): string {
  const e = err as { name?: string; message?: string } | null;
  return `${e?.name ?? 'Error'}: ${String(e?.message ?? '').split('\n')[0]?.slice(0, 100) ?? ''}`;
}

/**
 * Safari's answer for a tab it won't run scripts in until it reloads (seen
 * for tabs loaded before the extension was turned on): "Invalid call to
 * scripting.executeScript(). Could not execute script on this tab."
 */
function isScriptRefused(err: unknown): boolean {
  return /could not execute script/i.test(String((err as { message?: unknown } | null)?.message ?? ''));
}

/**
 * A tab of the site that can run our script, or why there is none:
 * `no-tab` (none open) or `needs-reload` (Safari refused to run the script in
 * a tab that has finished loading). Anything else (a tab still loading or
 * navigating, a check that timed out) is a failed read: throws TabFetchError,
 * and the next poll tries again.
 */
export async function openSiteTab(
  provider: TabReadProvider,
): Promise<{ tabId: number } | { state: 'no-tab' | 'needs-reload' }> {
  const { origin, tabPattern } = SITE_REQUESTS[provider];
  const tabs = (await browser.tabs.query({ url: tabPattern })) as TabLike[];
  const order = orderSiteTabs(tabs, origin);
  const trace: TabTrace = { tabs: order.length, used: null, refused: [], requests: [] };
  traces.set(provider, trace);
  if (order.length === 0) return { state: 'no-tab' };
  let needsReload = false;
  for (const [index, tabId] of order.slice(0, 3).entries()) {
    try {
      const results = await withTimeout('check the site tab', limits.check, () =>
        scripting().executeScript({ target: { tabId }, world: 'ISOLATED', func: stillOnSite, args: [origin] }),
      );
      if (results[0]?.result === true) {
        trace.used = index;
        return { tabId };
      }
      trace.refused.push(`#${index}: not on the site`);
    } catch (err) {
      trace.refused.push(`#${index}: ${shortError(err)}`);
      // An unknown status counts as loaded, so the reload hint still shows
      // if a browser leaves the field out.
      const loading = tabs.find((t) => t.id === tabId)?.status === 'loading';
      if (!loading && isScriptRefused(err)) needsReload = true;
    }
  }
  if (needsReload) return { state: 'needs-reload' };
  throw new TabFetchError('no tab of the site answered');
}

/**
 * A fetch for one provider that runs in tab `tabId`. Every request is checked
 * against the allowlist before anything is injected.
 */
export function tabFetch(provider: TabReadProvider, tabId: number) {
  return async (url: string, init: RequestInit = {}): Promise<Response> => {
    const req = checkSiteRequest(provider, url, init);
    const line = `${req.method} ${tracePath(req.path)}`;
    const trace = traces.get(provider);
    try {
      const results = await withTimeout('read in the site tab', limits.request, () =>
        scripting().executeScript({
          target: { tabId },
          world: 'ISOLATED',
          func: requestInTab,
          args: [req, limits.fetch],
        }),
      );
      const res = answerToResponse(results[0]?.result);
      trace?.requests.push(`${line} ${res.status}`);
      return res;
    } catch (err) {
      trace?.requests.push(`${line} ${shortError(err)}`);
      throw err;
    }
  };
}
