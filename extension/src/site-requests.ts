/**
 * The requests the cookie readers make to each site, as an allowlist.
 *
 * Why it exists: in Safari the readers can't call these sites from the
 * background (the request goes out without the user's sign-in cookie; see
 * docs/bug-audit/safari-api-host-permissions.md), so the Safari build runs
 * them inside an open tab of the site instead (tab-fetch.ts). A tab is the
 * user's real session, so that route must never become a general "fetch
 * anything as the user" tool. Every in-tab request is checked against this
 * list first: same origin as the tab, one of these methods and paths (no
 * query string), and only these header names. Anything else is refused
 * before a tab is touched. Header values and request bodies are not checked:
 * a body is only allowed on the listed POSTs, and the readers build it.
 *
 * Pure (no browser APIs), so it is unit-tested.
 */

import type { ProviderId } from './types';

export type TabReadProvider = 'claude' | 'chatgpt' | 'midjourney' | 'grok' | 'perplexity' | 'udio' | 'leonardo';

interface AllowedRequest {
  method: 'GET' | 'POST';
  path: RegExp;
  /** Lower-case header names the request may carry. */
  headers: readonly string[];
}

interface SiteRequests {
  /** The page origin: the tab must be on it, and every request goes to it. */
  origin: string;
  /** Match pattern for finding a tab of the site. */
  tabPattern: string;
  requests: readonly AllowedRequest[];
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

function site(origin: string, requests: readonly AllowedRequest[]): SiteRequests {
  return { origin, tabPattern: `${origin}/*`, requests };
}

export const SITE_REQUESTS: Readonly<Record<TabReadProvider, SiteRequests>> = {
  claude: site('https://claude.ai', [
    { method: 'GET', path: /^\/api\/organizations$/, headers: [] },
    { method: 'GET', path: new RegExp(`^/api/organizations/${UUID}/usage$`, 'i'), headers: [] },
  ]),
  chatgpt: site('https://chatgpt.com', [
    { method: 'GET', path: /^\/api\/auth\/session$/, headers: [] },
    { method: 'GET', path: /^\/backend-api\/me$/, headers: ['authorization'] },
    { method: 'GET', path: /^\/backend-api\/wham\/usage$/, headers: ['authorization'] },
    { method: 'POST', path: /^\/backend-api\/conversation\/init$/, headers: ['authorization', 'content-type'] },
  ]),
  midjourney: site('https://www.midjourney.com', [
    { method: 'GET', path: /^\/api\/user-account$/, headers: ['x-csrf-protection'] },
  ]),
  grok: site('https://grok.com', [
    { method: 'GET', path: /^\/rest\/subscriptions$/, headers: [] },
    { method: 'POST', path: /^\/rest\/rate-limits$/, headers: ['content-type'] },
    {
      method: 'POST',
      path: /^\/grok_api_v2\.GrokBuildBilling\/GetGrokCreditsConfig$/,
      headers: ['content-type', 'x-grpc-web'],
    },
  ]),
  perplexity: site('https://www.perplexity.ai', [
    { method: 'GET', path: /^\/api\/auth\/session$/, headers: [] },
    { method: 'GET', path: /^\/rest\/user\/settings$/, headers: [] },
    { method: 'GET', path: /^\/rest\/rate-limit\/all$/, headers: [] },
    { method: 'GET', path: /^\/rest\/billing\/quota$/, headers: [] },
    { method: 'GET', path: /^\/rest\/billing\/credits$/, headers: [] },
  ]),
  udio: site('https://www.udio.com', [
    { method: 'GET', path: /^\/api\/users\/current\/api-usage$/, headers: ['accept'] },
    { method: 'GET', path: /^\/api\/subscriptions$/, headers: ['accept'] },
  ]),
  leonardo: site('https://app.leonardo.ai', [
    { method: 'GET', path: /^\/api\/auth\/get-session$/, headers: [] },
  ]),
};

export const TAB_READ_PROVIDERS = Object.keys(SITE_REQUESTS) as TabReadProvider[];

export function isTabReadProvider(id: ProviderId | string): id is TabReadProvider {
  return (TAB_READ_PROVIDERS as readonly string[]).includes(id);
}

/** A body that can cross into the tab: text, or bytes as plain numbers. */
export type WireBody = { kind: 'text'; value: string } | { kind: 'bytes'; value: number[] };

/** A request that passed the allowlist, in the form the tab runs it. */
export interface CheckedRequest {
  origin: string;
  path: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body: WireBody | null;
}

export class SiteRequestRefused extends Error {
  constructor(reason: string) {
    super(`request not allowed in the site's tab: ${reason}`);
    this.name = 'SiteRequestRefused';
  }
}

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers) return {};
  const out: Record<string, string> = {};
  new Headers(headers).forEach((value, name) => {
    out[name.toLowerCase()] = value;
  });
  return out;
}

function wireBody(body: BodyInit | null | undefined): WireBody | null {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return { kind: 'text', value: body };
  if (body instanceof Uint8Array) return { kind: 'bytes', value: Array.from(body) };
  throw new SiteRequestRefused('unsupported body type');
}

/**
 * Checks one reader request against the provider's allowlist. Throws
 * SiteRequestRefused (a programming error, never a user state) when it isn't
 * on the list.
 */
export function checkSiteRequest(provider: TabReadProvider, url: string, init: RequestInit = {}): CheckedRequest {
  const allowed = SITE_REQUESTS[provider];
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SiteRequestRefused('not a URL');
  }
  if (parsed.origin !== allowed.origin) throw new SiteRequestRefused(`other origin ${parsed.origin}`);
  if (parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new SiteRequestRefused('query, fragment or credentials in the URL');
  }
  const method = (init.method ?? 'GET').toUpperCase();
  const rule = allowed.requests.find((r) => r.method === method && r.path.test(parsed.pathname));
  if (!rule) throw new SiteRequestRefused(`${method} ${parsed.pathname} is not on the list`);
  const headers = headerRecord(init.headers);
  const extra = Object.keys(headers).filter((name) => !rule.headers.includes(name));
  if (extra.length > 0) throw new SiteRequestRefused(`header ${extra.join(', ')} is not on the list`);
  const body = wireBody(init.body);
  if (body && method !== 'POST') throw new SiteRequestRefused('body on a GET');
  return { origin: allowed.origin, path: parsed.pathname, method: rule.method, headers, body };
}
