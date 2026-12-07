/**
 * The content-script side of the self-test's in-tab probes (tab-probes.ts),
 * `--diagnostics` builds only. Deliberately imports nothing with side
 * effects (the caller passes its runtime in), so other builds drop all of it.
 */

import { SIGN_IN_PROBES, type SignInProbe } from './sign-in-probes';
import type { ProviderId } from '../types';

export const TAB_PROBE_MESSAGE = 'DIAGNOSTICS_TAB_PROBE';

export interface TabProbeMessage {
  kind: typeof TAB_PROBE_MESSAGE;
  provider: ProviderId;
}

/** What the content script answers: never the body. */
export type TabProbeAnswer = { status: number; signedIn: boolean } | { error: string };

/** Cookie probes only: ElevenLabs reads with a token, not a cookie session. */
export function cookieProbes(): SignInProbe[] {
  return SIGN_IN_PROBES.filter((p) => p.signedIn !== null);
}

/**
 * Runs in the tab (scripting.executeScript serializes it), so it must not use
 * anything from outside its own body.
 */
export async function fetchInTab(
  url: string,
  headers: Record<string, string> | null,
): Promise<{ status: number; body: unknown } | { error: string }> {
  try {
    const res = await fetch(url, { credentials: 'include', headers: headers ?? undefined });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } catch (err) {
    const e = err as { name?: string; message?: string } | null;
    return { error: `${e?.name ?? 'Error'}: ${String(e?.message ?? '').slice(0, 120)}` };
  }
}

interface RuntimeLike {
  id: string;
  onMessage: {
    addListener(listener: (message: unknown, sender: { id?: string; tab?: unknown }) => Promise<TabProbeAnswer> | undefined): void;
  };
}

/**
 * Answers the background's TAB_PROBE_MESSAGE from inside a site's tab: does
 * that site's own sign-in request (fixed URL from SIGN_IN_PROBES, only if it
 * is this page's host) and returns status plus yes/no. Only the extension's
 * background may ask: a message from another tab's content script carries
 * `sender.tab` and is ignored.
 */
export function listenForTabProbes(runtime: RuntimeLike): void {
  runtime.onMessage.addListener((message, sender) => {
    const msg = message as Partial<TabProbeMessage> | undefined;
    if (msg?.kind !== TAB_PROBE_MESSAGE) return undefined;
    if (sender.id !== runtime.id || sender.tab) return undefined;
    const probe = cookieProbes().find((p) => p.provider === msg.provider && new URL(p.url).host === location.host);
    const signedIn = probe?.signedIn;
    if (!probe || !signedIn) return Promise.resolve<TabProbeAnswer>({ error: 'no probe for this site' });
    return (async (): Promise<TabProbeAnswer> => {
      const answer = await fetchInTab(probe.url, probe.headers ?? null);
      if ('error' in answer) return answer;
      return { status: answer.status, signedIn: signedIn(answer.status, answer.body) };
    })();
  });
}
