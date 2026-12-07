/**
 * Keeps a CryptoKey-in-IndexedDB check that froze once from freezing again.
 *
 * Before the key-store checks start, a marker is saved to `storage.local`
 * (and the save awaited); when they return (pass, fail or timeout) it is
 * marked finished. A marker still unfinished at the next run means the last
 * attempt froze the extension, so those checks are skipped until the owner
 * presses "Retry key storage check" on the self-test page, which clears it.
 * Without this, a diagnostics build whose background froze on that check
 * would freeze again at every background start.
 *
 * One marker for the background's checks, one for the self-test page's.
 * Storage is injected, so this runs under node tests. Only bundled into
 * `--diagnostics` builds.
 */

import { describeError } from './report';

export const BACKGROUND_ATTEMPT_KEY = 'tokenomicsSelfTestKeyStoreAttempt';
export const PAGE_ATTEMPT_KEY = 'tokenomicsSelfTestPageKeyStoreAttempt';

export interface KeyStoreAttempt {
  at: number;
  runId: string;
  finished: boolean;
  /** Set once finished: every check passed. */
  ok?: boolean;
}

/** The subset of a storage area this module uses. */
export interface AttemptArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export type AttemptDecision = { run: true } | { run: false; reason: string };

function parseAttempt(raw: unknown): KeyStoreAttempt | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { at, runId, finished, ok } = raw as Record<string, unknown>;
  if (typeof at !== 'number' || typeof runId !== 'string') return null;
  return { at, runId, finished: finished === true, ...(typeof ok === 'boolean' ? { ok } : {}) };
}

export async function readAttempt(area: AttemptArea, key: string): Promise<KeyStoreAttempt | null> {
  return parseAttempt((await area.get(key))[key]);
}

export function neverFinishedReason(attempt: KeyStoreAttempt): string {
  const when = Number.isFinite(attempt.at) ? new Date(attempt.at).toISOString() : 'unknown time';
  return `an earlier attempt never finished (${attempt.runId}, ${when})`;
}

/**
 * Whether to run the key-store checks now. If so, the marker is already saved
 * when this returns. Any storage error means "don't run": without a saved
 * marker a freeze could not be told apart next time.
 */
export async function beginAttempt(
  area: AttemptArea,
  key: string,
  runId: string,
  now: number = Date.now(),
): Promise<AttemptDecision> {
  try {
    const previous = await readAttempt(area, key);
    if (previous && !previous.finished) return { run: false, reason: neverFinishedReason(previous) };
    const attempt: KeyStoreAttempt = { at: now, runId, finished: false };
    await area.set({ [key]: attempt });
    return { run: true };
  } catch (err) {
    return { run: false, reason: `could not save the attempt marker first (${describeError(err)})` };
  }
}

/** Records that the checks returned. Never throws: the marker is evidence only. */
export async function finishAttempt(
  area: AttemptArea,
  key: string,
  runId: string,
  ok: boolean,
  now: number = Date.now(),
): Promise<void> {
  try {
    const started = await readAttempt(area, key);
    const attempt: KeyStoreAttempt = { at: started?.runId === runId ? started.at : now, runId, finished: true, ok };
    await area.set({ [key]: attempt });
  } catch {
    // A marker left unfinished only makes the next run skip; nothing breaks.
  }
}

/** "Retry key storage check": forget both markers. */
export async function clearAttempts(area: AttemptArea): Promise<void> {
  await area.remove(BACKGROUND_ATTEMPT_KEY);
  await area.remove(PAGE_ATTEMPT_KEY);
}

/**
 * Automatic background runs repeat the key-store checks at most once per
 * background start: after a finished attempt, later runs in the same start
 * skip them. Page-started runs don't use this.
 */
export function autoKeyStoreRepeatSkip(attempt: KeyStoreAttempt | null, ranThisStart: boolean): string | null {
  if (!ranThisStart || !attempt?.finished) return null;
  return `already ran since the background started (${attempt.runId}, ${attempt.ok ? 'passed' : 'did not pass'})`;
}
