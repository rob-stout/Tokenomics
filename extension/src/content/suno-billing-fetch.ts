/**
 * Suno's billing read for the background's one-shot (one-shot.ts): passed to
 * `scripting.executeScript({ func })` and run in a suno.com tab whose content
 * script was cut off by an extension update; its result comes back as the
 * return value.
 *
 * SELF-CONTAINED: executeScript sends only this function's source into the
 * page, so it may not use any import, module variable or helper (a test
 * runs its source on its own). It mirrors suno-watch's read: the Clerk
 * `__session` cookie as the Bearer for the one billing request (tests hold
 * the cookie parsing equal to suno.ts readSessionToken). The token never
 * leaves the page; only the billing fields named in `fields` (suno.ts
 * SUNO_BILLING_FIELDS, the ones pickBilling reads) come back, and only as
 * plain numbers, booleans or short strings, for the background to check
 * again with pickBilling. Never throws.
 */

export type SunoBillingFetch = { status: 'ok'; billing: Record<string, number | boolean | string> } | { status: string };

export async function fetchSunoBillingInPage(url: string, fields: string[], timeoutMs: number): Promise<SunoBillingFetch> {
  try {
    if (location.hostname !== 'suno.com') return { status: 'wrong-site' };
    let token: string | null = null;
    for (const part of document.cookie.split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0 || part.slice(0, eq).trim() !== '__session') continue;
      const value = part.slice(eq + 1).trim();
      token = /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value) ? value : null;
      break;
    }
    if (!token) return { status: 'no-token' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
      if (!res.ok) return { status: `http-${res.status}` };
      const raw: unknown = await res.json();
      const billing: Record<string, number | boolean | string> = {};
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const field of fields) {
          const v = (raw as Record<string, unknown>)[field];
          if (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 64)) billing[field] = v;
        }
      }
      return { status: 'ok', billing };
    } catch {
      return { status: controller.signal.aborted ? 'timeout' : 'network-error' };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { status: 'script-error' };
  }
}
