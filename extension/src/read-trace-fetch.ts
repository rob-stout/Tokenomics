/**
 * Read-trace steps for a reader's requests and for how a read ended.
 *
 * Readers make their requests through a `SiteFetch`; wrapping it here adds
 * one step per request (endpoint label, HTTP status or failure kind,
 * duration) without touching the readers' parsing. The label comes from a
 * fixed table of the readers' own endpoints, so no URL, id or query ever
 * reaches a trace; an unknown endpoint is just `request`.
 *
 * Pure (no browser APIs): unit-tested under node.
 */

import type { SiteFetch } from './site-fetch';
import { ShapeError } from './shape-error';
import { TimeoutError } from './timeout';
import { stepFails, type TraceRecorder, type TraceResult, type TraceStepName } from './read-trace-core';
import type { ProviderId } from './types';

// ── Endpoint labels ────────────────────────────────────────────────────────

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** host + path pattern → label. Every reader's endpoint (see the provider modules). */
const ENDPOINTS: readonly { host: string; path: RegExp; label: TraceStepName }[] = [
  { host: 'claude.ai', path: /^\/api\/organizations$/, label: 'organizations' },
  { host: 'claude.ai', path: new RegExp(`^/api/organizations/${ID}/usage$`, 'i'), label: 'usage' },
  { host: 'chatgpt.com', path: /^\/api\/auth\/session$/, label: 'session' },
  { host: 'chatgpt.com', path: /^\/backend-api\/me$/, label: 'account' },
  { host: 'chatgpt.com', path: /^\/backend-api\/wham\/usage$/, label: 'codex-usage' },
  { host: 'chatgpt.com', path: /^\/backend-api\/conversation\/init$/, label: 'chat-limits' },
  { host: 'www.midjourney.com', path: /^\/api\/user-account$/, label: 'account' },
  { host: 'grok.com', path: /^\/rest\/subscriptions$/, label: 'subscriptions' },
  { host: 'grok.com', path: /^\/rest\/rate-limits$/, label: 'rate-limits' },
  { host: 'grok.com', path: /^\/grok_api_v2\.GrokBuildBilling\/GetGrokCreditsConfig$/, label: 'credits' },
  { host: 'www.perplexity.ai', path: /^\/api\/auth\/session$/, label: 'session' },
  { host: 'www.perplexity.ai', path: /^\/rest\/user\/settings$/, label: 'settings' },
  { host: 'www.perplexity.ai', path: /^\/rest\/rate-limit\/all$/, label: 'rate-limits' },
  { host: 'www.perplexity.ai', path: /^\/rest\/billing\/quota$/, label: 'quota' },
  { host: 'www.perplexity.ai', path: /^\/rest\/billing\/credits$/, label: 'credits' },
  { host: 'www.udio.com', path: /^\/api\/users\/current\/api-usage$/, label: 'usage' },
  { host: 'www.udio.com', path: /^\/api\/subscriptions$/, label: 'subscriptions' },
  { host: 'app.leonardo.ai', path: /^\/api\/auth\/get-session$/, label: 'session' },
  { host: 'api.leonardo.ai', path: /^\/v1\/graphql$/, label: 'balance' },
  { host: 'cloud.leonardo.ai', path: /^\/api\/rest\/v1\/me$/, label: 'balance' },
  { host: 'api.us.elevenlabs.io', path: /^\/v1\/user\/subscription$/, label: 'subscription' },
];

/** The label for a reader's request URL; `request` for anything not in the table. */
export function endpointLabel(url: string): TraceStepName {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'request';
  }
  if (parsed.protocol !== 'https:') return 'request';
  const hit = ENDPOINTS.find((e) => e.host === parsed.hostname && e.path.test(parsed.pathname));
  return hit?.label ?? 'request';
}

// ── Failure kinds ──────────────────────────────────────────────────────────

/** `ok` for 2xx, else `http-<status>`. */
export function httpResult(status: number): TraceResult {
  return status >= 200 && status < 300 ? 'ok' : `http-${status}`;
}

function errorName(err: unknown): string {
  return typeof err === 'object' && err !== null && typeof (err as { name?: unknown }).name === 'string'
    ? (err as { name: string }).name
    : '';
}

function errorMessage(err: unknown): string {
  return typeof err === 'object' && err !== null ? String((err as { message?: unknown }).message ?? '') : '';
}

/**
 * The failure kind of a request that threw. Only the error's type (and, for
 * the in-tab route's own errors, the name it puts first) is looked at; no
 * message text is kept.
 */
export function requestFailure(err: unknown): TraceResult {
  if (err instanceof TimeoutError) return 'timeout';
  const name = errorName(err);
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  // fetch rejects with a TypeError when the network or CORS fails.
  if (name === 'TypeError') return 'network-error';
  if (name === 'TabFetchError') {
    // tab-fetch.ts puts the in-tab error's name first ("TimeoutError: …").
    const message = errorMessage(err);
    if (message.startsWith('TimeoutError')) return 'timeout';
    if (message.startsWith('TypeError')) return 'network-error';
    return 'inject-failed';
  }
  return 'error';
}

// ── The traced fetch ───────────────────────────────────────────────────────

/**
 * Endpoints each reader can do without: it catches their failure and reads
 * on (a plan lookup, an allowance a free plan doesn't have, a session probe
 * with a fallback). A failure there is recorded as tolerated, so it is never
 * the first failure and never fails the read by itself. Read from the
 * provider modules (perplexity.ts getOptionalJson / fetchPlan /
 * assertSignedIn, chatgpt.ts fetchExactChatGPTReading / detectChatGPTPlan,
 * grok.ts fetchPlanInfo / fetchCreditsPool, udio.ts subscriptions,
 * leonardo.ts fetchLeonardoSessionCredentials).
 */
export const OPTIONAL_ENDPOINTS: Partial<Record<ProviderId, readonly TraceStepName[]>> = {
  perplexity: ['session', 'settings', 'quota', 'credits'],
  chatgpt: ['account', 'codex-usage', 'chat-limits'],
  grok: ['subscriptions', 'credits'],
  udio: ['subscriptions'],
  leonardo: ['session'],
};

export interface TracedFetchOptions {
  /** Endpoint labels whose failure the reader tolerates (OPTIONAL_ENDPOINTS). */
  optional?: readonly TraceStepName[];
  now?: () => number;
}

/**
 * `siteFetch` that records each request on `trace`. Behaves exactly like the
 * fetch it wraps: same response, same rejection.
 */
export function tracedFetch(trace: TraceRecorder, siteFetch: SiteFetch, options: TracedFetchOptions = {}): SiteFetch {
  const now = options.now ?? Date.now;
  const optional = new Set(options.optional ?? []);
  return async (url, init) => {
    const label = endpointLabel(url);
    const tolerated = optional.has(label);
    const started = now();
    try {
      const res = await siteFetch(url, init);
      trace.step(label, httpResult(res.status), undefined, now() - started, tolerated);
      return res;
    } catch (err) {
      trace.step(label, requestFailure(err), undefined, now() - started, tolerated);
      throw err;
    }
  };
}

// ── How a read ended ───────────────────────────────────────────────────────

/** The steps after the requests, in order. */
const TAIL: readonly TraceStepName[] = ['sign-in', 'parse', 'store', 'sync'];

function skipRest(trace: TraceRecorder, from: TraceStepName): void {
  for (const step of TAIL.slice(TAIL.indexOf(from) + 1)) trace.step(step, 'skipped');
}

export interface ReadErrorKinds {
  /** The reader's "not signed in" error class(es). */
  isAuth: (err: unknown) => boolean;
  /** The reader's rate-limit error class(es). */
  isRateLimit: (err: unknown) => boolean;
  /** An auth error here means the user's pasted key was refused. */
  usingApiKey?: boolean;
}

/**
 * Records where a read that threw stopped: after `parse ok` the store failed;
 * a refused sign-in is `sign-in signed-out` (or `key-rejected`); a response
 * that didn't match is `parse bad-shape`; a request that already failed is
 * followed by skipped steps only. The remaining steps are recorded as skipped.
 */
export function traceReadError(trace: TraceRecorder, err: unknown, kinds: ReadErrorKinds): void {
  if (trace.last()?.step === 'parse') {
    trace.step('store', 'store-failed');
    trace.step('sync', 'skipped');
    return;
  }
  if (kinds.isAuth(err)) {
    trace.step('sign-in', kinds.usingApiKey ? 'key-rejected' : 'signed-out');
    skipRest(trace, 'sign-in');
    return;
  }
  if (err instanceof ShapeError || err instanceof SyntaxError) {
    trace.step('sign-in', 'ok');
    trace.step('parse', 'bad-shape');
    skipRest(trace, 'parse');
    return;
  }
  // A rate limit, or the request just before the throw failed: its step
  // already says why. Only the last step counts: an earlier, tolerated
  // failure (an optional endpoint) didn't stop the read.
  const last = trace.last();
  if (kinds.isRateLimit(err) || (last !== undefined && stepFails(last))) {
    for (const step of TAIL) trace.step(step, 'skipped');
    return;
  }
  trace.step('parse', 'error');
  skipRest(trace, 'parse');
}

/** The steps of a read that got its numbers: signed in, parsed. Store and sync follow. */
export function traceReadOk(trace: TraceRecorder): void {
  trace.step('sign-in', 'ok');
  trace.step('parse', 'ok');
}

/** The reading was stored and the bridge send scheduled: the read succeeded. */
export function traceStored(trace: TraceRecorder): void {
  trace.step('store', 'ok');
  trace.step('sync', 'ok', 'scheduled');
  trace.outcome(true);
}
