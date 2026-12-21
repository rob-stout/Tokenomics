/**
 * Self-test builds only: what an `executeScript` function sees in a tab
 * whose page-reader copy doesn't answer, logged as one `orphan probe` line.
 * Settles how Safari treats such tabs (can a script injected now reach the
 * new background?) instead of guessing. Status words and booleans only.
 *
 * `orphanProbeInPage` is SELF-CONTAINED (executeScript sends only its source).
 */

export interface OrphanProbe {
  browser: string;
  chrome: string;
  runtimeId: boolean;
  send: string;
  guards: string;
  incognitoFlag: string;
}

export async function orphanProbeInPage(): Promise<OrphanProbe> {
  const g = globalThis as unknown as Record<string, unknown>;
  const api = (g.browser ?? g.chrome) as
    | { runtime?: { id?: unknown; sendMessage?: (m: unknown) => unknown }; extension?: { inIncognitoContext?: unknown } }
    | undefined;
  let send = 'no-api';
  const rt = api?.runtime;
  if (rt && typeof rt.sendMessage === 'function') {
    try {
      send = await Promise.race([
        Promise.resolve(rt.sendMessage({ kind: 'TAB_PRIVACY_ASK' })).then(
          (reply) => ((reply as { kind?: unknown } | null)?.kind === 'TAB_PRIVACY' ? 'answered' : 'resolved-other'),
          (err: unknown) => `rejected ${(err as { name?: unknown } | null)?.name ?? 'Error'}`,
        ),
        new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 1_000)),
      ]);
    } catch (err) {
      send = `threw ${(err as { name?: unknown } | null)?.name ?? 'Error'}`;
    }
  }
  // Window guards older builds' copies set in their world.
  const guards = ['__tokenomics_suno_active__', '__tokenomics_gemini_relay_active__'].filter((k) => k in g).length;
  return {
    browser: typeof g.browser,
    chrome: typeof g.chrome,
    runtimeId: Boolean(rt?.id),
    send: String(send).slice(0, 40),
    guards: String(guards),
    incognitoFlag: typeof api?.extension?.inIncognitoContext,
  };
}

/** `browser object, chrome object, runtime id yes, send answered, old guards 0, incognito flag boolean`. */
export function describeOrphanProbe(raw: unknown): string {
  const p = (raw ?? {}) as Partial<Record<keyof OrphanProbe, unknown>>;
  const word = (v: unknown) => (typeof v === 'string' ? v.replace(/[^\w -]/g, '').slice(0, 40) : 'unknown');
  return [
    `browser ${word(p.browser)}`,
    `chrome ${word(p.chrome)}`,
    `runtime id ${p.runtimeId === true ? 'yes' : 'no'}`,
    `send ${word(p.send)}`,
    `old guards ${word(p.guards)}`,
    `incognito flag ${word(p.incognitoFlag)}`,
  ].join(', ');
}
