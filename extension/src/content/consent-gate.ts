/**
 * Consent gate for MAIN-world content scripts.
 *
 * A MAIN-world script runs in the page and can't read extension storage, so it
 * can't check consent itself. Its ISOLATED-world relay can: the relay posts GO
 * once the user has agreed and STOP when they withdraw, and the MAIN script
 * makes no request (and posts nothing) until it has seen GO. READY lets the
 * MAIN script ask again in case the relay's first GO was posted before its
 * listener existed (both run at document_start, in no guaranteed order).
 *
 * Pure: no browser APIs, so it can be bundled into MAIN-world scripts and tested.
 */

export type GateSignal = 'GO' | 'STOP' | 'READY';

/** The gate signal carried by a window message for `tag`, or null. */
export function gateSignal(data: unknown, tag: string): GateSignal | null {
  const d = data as { tag?: unknown; kind?: unknown } | null | undefined;
  if (!d || d.tag !== tag) return null;
  return d.kind === 'GO' || d.kind === 'STOP' || d.kind === 'READY' ? d.kind : null;
}

export interface ConsentGate {
  readonly allowed: boolean;
  /** Applies GO / STOP. Returns true when this call opened a closed gate. */
  apply(signal: GateSignal): boolean;
}

/** Starts closed: nothing is read until the relay says the user agreed. */
export function createConsentGate(): ConsentGate {
  let allowed = false;
  return {
    get allowed() {
      return allowed;
    },
    apply(signal) {
      if (signal === 'STOP') {
        allowed = false;
        return false;
      }
      if (signal !== 'GO' || allowed) return false;
      allowed = true;
      return true;
    },
  };
}
