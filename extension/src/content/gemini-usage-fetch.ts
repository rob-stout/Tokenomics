/**
 * The Gemini app's usage request, made from inside gemini.google.com with
 * the page's own session tokens. One function, used two ways:
 *   - gemini-main.ts (the MAIN-world content script) calls it for every read;
 *   - the background passes it to `scripting.executeScript({ func, world:
 *     'MAIN' })` for a one-shot read of a tab whose content scripts were cut
 *     off by an extension update (one-shot.ts), and gets its result back as
 *     the return value.
 *
 * So it must be SELF-CONTAINED: executeScript sends only this function's
 * source into the page, so it may not use any import, module variable or
 * helper — only its arguments and the page's own globals. A test runs its
 * source on its own to hold that.
 *
 * It returns the response text (the usage payload; parsed by the caller with
 * gemini.ts) or a status word. The tokens never leave the page. Never throws,
 * leaves nothing behind in the page.
 */

/** The usage answer is a few KB; anything far larger is not it (both callers cap at this). */
export const MAX_GEMINI_RESPONSE_CHARS = 200_000;

export type GeminiUsageFetch = { status: 'ok'; text: string } | { status: string };

export async function fetchGeminiUsageInPage(timeoutMs: number, maxChars: number): Promise<GeminiUsageFetch> {
  try {
    if (location.hostname !== 'gemini.google.com') return { status: 'wrong-site' };
    const wiz = ((window as unknown as Record<string, unknown>).WIZ_global_data ?? {}) as Record<string, unknown>;
    const token = (key: string): string => (typeof wiz[key] === 'string' ? (wiz[key] as string) : '');
    // No session tokens: signed out (or the page hasn't set them yet).
    if (!token('SNlM0e') && !token('FdrFJe')) return { status: 'no-tokens' };
    const params = new URLSearchParams({
      rpcids: 'jSf9Qc',
      'source-path': '/usage',
      bl: token('cfb2h'),
      'f.sid': token('FdrFJe'),
      hl: 'en',
      _reqid: String(Math.floor(Math.random() * 1e6)),
      rt: 'c',
    });
    const body = new URLSearchParams();
    body.set('f.req', JSON.stringify([[['jSf9Qc', '[]', null, 'generic']]]));
    if (token('SNlM0e')) body.set('at', token('SNlM0e'));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch('/_/BardChatUi/data/batchexecute?' + params.toString(), {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: body.toString(),
        signal: controller.signal,
      });
      if (!res.ok) return { status: `http-${res.status}` };
      const text = await res.text();
      return { status: 'ok', text: text.slice(0, maxChars) };
    } catch {
      return { status: controller.signal.aborted ? 'timeout' : 'network-error' };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { status: 'script-error' };
  }
}
