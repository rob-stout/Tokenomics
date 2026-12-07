/**
 * Self-test results and their plain-text report. Pure (no browser APIs) so it
 * runs under node:test. Only bundled into `--diagnostics` builds.
 */

import { TimeoutError, withTimeout } from '../timeout';

export type CheckStatus = 'ok' | 'fail' | 'timeout' | 'skip';

export interface CheckResult {
  name: string;
  status: CheckStatus;
  detail: string;
  ms: number;
}

/** Default per-check limit: long enough for a slow network call, short enough to finish the page. */
export const CHECK_TIMEOUT_MS = 5_000;

/** Thrown by a check to report "skip" with a reason instead of a failure. */
export class SkipCheck extends Error {
  override readonly name = 'SkipCheck';
}

/**
 * Error text safe to print: the error's name and first line, capped. Checks
 * never put secrets in errors, but a browser message can quote a URL. A JSON
 * parse error quotes the response it choked on, so it gets a fixed text.
 */
export function describeError(err: unknown): string {
  if ((err instanceof Error || err instanceof DOMException) && err.name === 'SyntaxError') {
    return 'SyntaxError: the response was not valid JSON';
  }
  if (err instanceof Error || err instanceof DOMException) {
    const first = (err.message.split('\n')[0] ?? '').slice(0, 160);
    return first ? `${err.name}: ${first}` : err.name;
  }
  return typeof err === 'string' ? err.slice(0, 160) : 'unknown error';
}

/**
 * Runs one check under its own time limit, so a hang only costs that check.
 * `run` returns the detail text for an "ok" line.
 */
export async function runCheck(
  name: string,
  run: (signal: AbortSignal) => Promise<string>,
  timeoutMs = CHECK_TIMEOUT_MS,
  now: () => number = () => performance.now(),
): Promise<CheckResult> {
  const started = now();
  const elapsed = () => Math.round(now() - started);
  try {
    const detail = await withTimeout(name, timeoutMs, run);
    return { name, status: 'ok', detail, ms: elapsed() };
  } catch (err) {
    if (err instanceof TimeoutError) return { name, status: 'timeout', detail: `no answer after ${timeoutMs} ms`, ms: elapsed() };
    if (err instanceof SkipCheck) return { name, status: 'skip', detail: err.message, ms: elapsed() };
    return { name, status: 'fail', detail: describeError(err), ms: elapsed() };
  }
}

/** `name: status — detail (ms)`, one line per check. */
export function formatLine(result: CheckResult): string {
  const detail = result.detail.replace(/\s+/g, ' ').trim();
  return `${result.name}: ${result.status}${detail ? ` — ${detail}` : ''} (${result.ms} ms)`;
}

export function formatReport(results: readonly CheckResult[]): string {
  return results.map(formatLine).join('\n');
}

/** Puts `prefix.` in front of each name, e.g. `page.` / `worker.`. */
export function prefixed(prefix: string, results: readonly CheckResult[]): CheckResult[] {
  return results.map((r) => ({ ...r, name: `${prefix}.${r.name}` }));
}

// ── Background context and the CryptoKey checks ────────────

/** The CryptoKey-in-IndexedDB checks, in run order; one report line each. */
export const KEY_STORE_CHECKS = [
  'idb.cryptoKey.generate',
  'idb.cryptoKey.put',
  'idb.cryptoKey.get',
  'idb.cryptoKey.use',
  'idb.cryptoKey.delete',
] as const;

export const KEY_STORE_SKIP_REASON = 'known to freeze a Safari service worker';

/** One "skip" line per CryptoKey check, so the report still names each call. */
export function skippedKeyStoreChecks(reason: string = KEY_STORE_SKIP_REASON): CheckResult[] {
  return KEY_STORE_CHECKS.map((name) => ({ name, status: 'skip', detail: reason, ms: 0 }));
}

export type ReportedContext = 'service_worker' | 'page' | 'other';

/** `env.context` detail: the context first, so it can be read back (backgroundContextFrom). */
export function describeContext(context: ReportedContext, manifestBackground: string): string {
  return `${context}; manifest background: ${manifestBackground}`;
}

/** The context an `env.context` line reported, or null if there is none (the background didn't answer). */
export function backgroundContextFrom(results: readonly CheckResult[]): ReportedContext | null {
  const line = results.find((r) => r.name === 'env.context' && r.status === 'ok');
  const context = line?.detail.split(';')[0]?.trim();
  return context === 'service_worker' || context === 'page' || context === 'other' ? context : null;
}

/**
 * Why the background's CryptoKey checks must not run, or null to run them.
 * In Safari's extension service worker the first put deadlocks the whole
 * extension, so they run only once the background has said it is not one.
 */
export function backgroundKeyStoreSkip(context: ReportedContext | null, safariBuild: boolean): string | null {
  if (context === null) return 'the background did not report its context';
  if (context === 'service_worker' && safariBuild) return KEY_STORE_SKIP_REASON;
  return null;
}
