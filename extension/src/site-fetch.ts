/**
 * How a cookie reader reaches its site. Readers take a `SiteFetch` and use it
 * exactly like `fetch`, so their parsing and mapping code is the same on every
 * browser; only the transport differs:
 *
 * - Chrome and Edge: plain `fetch` from the background, as always.
 * - Safari: the request runs in an open tab of the site (tab-fetch.ts),
 *   because Safari leaves the sign-in cookie off the background's requests.
 */

export type SiteFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The background's own fetch (Chrome, Edge, and the readers' default). */
export const directFetch: SiteFetch = (url, init) => fetch(url, init);
