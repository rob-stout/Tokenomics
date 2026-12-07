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
 *   refuses to run if the tab has meanwhile navigated to another origin.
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

/**
 * Runs inside the tab (scripting.executeScript serializes it), so it must not
 * use anything from outside its own body.
 */
async function requestInTab(req: CheckedRequest): Promise<TabAnswer> {
  if (location.origin !== req.origin) return { error: 'the tab is on another site now' };
  const init: RequestInit = { method: req.method, headers: req.headers, credentials: 'include' };
  if (req.body) init.body = req.body.kind === 'text' ? req.body.value : new Uint8Array(req.body.value);
  try {
    const res = await fetch(req.origin + req.path, init);
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
    }
    return { status: res.status, contentType: res.headers.get('content-type'), bodyBase64: btoa(binary) };
  } catch (err) {
    const e = err as { name?: string; message?: string } | null;
    return { error: `${e?.name ?? 'Error'}: ${String(e?.message ?? '').slice(0, 120)}` };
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
}

/**
 * The best tab to read through: loaded, not discarded, on the site's origin;
 * the active one first, then the most recently used.
 */
export function pickSiteTab(tabs: readonly TabLike[], origin: string): number | null {
  const usable = tabs.filter(
    (t) =>
      typeof t.id === 'number' &&
      !t.discarded &&
      (t.url === undefined || t.url.startsWith(`${origin}/`)),
  );
  const score = (t: TabLike) => (t.status === 'complete' ? 2 : 0) + (t.active ? 1 : 0);
  usable.sort((a, b) => score(b) - score(a) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  return usable[0]?.id ?? null;
}

export async function findSiteTab(provider: TabReadProvider): Promise<number | null> {
  const { origin, tabPattern } = SITE_REQUESTS[provider];
  const tabs = (await browser.tabs.query({ url: tabPattern })) as TabLike[];
  return pickSiteTab(tabs, origin);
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

interface ScriptingLike {
  executeScript(details: {
    target: { tabId: number };
    world?: 'ISOLATED' | 'MAIN';
    func: (req: CheckedRequest) => Promise<TabAnswer>;
    args: [CheckedRequest];
  }): Promise<{ result?: unknown }[]>;
}

function scripting(): ScriptingLike {
  const api = (browser as unknown as { scripting?: ScriptingLike }).scripting;
  if (!api) throw new TabFetchError('scripting API not available');
  return api;
}

/**
 * A fetch for one provider that runs in tab `tabId`. Every request is checked
 * against the allowlist before anything is injected.
 */
export function tabFetch(provider: TabReadProvider, tabId: number) {
  return async (url: string, init: RequestInit = {}): Promise<Response> => {
    const req = checkSiteRequest(provider, url, init);
    const results = await scripting().executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: requestInTab,
      args: [req],
    });
    return answerToResponse(results[0]?.result);
  };
}
