/**
 * Background only: collects finished read traces and writes them in one
 * batch a moment later, so polls finishing together (alarms, Refresh) cost
 * one storage write. A trace with the same shape as the stored one is only
 * written again once TRACE_REFRESH_MS has passed, so a provider that reads
 * fine every 5 minutes writes at most every 30.
 *
 * The stored copy is read once per background start (at the first flush,
 * never on a read's path) and kept in memory after that.
 */

import { hasConsent, setProviderData } from './storage';
import { boundTraces, mergeTrace, setTraceSink, touchTrace, type ReadTrace, type StoredTraces } from './read-trace-core';
import { loadStoredTraces, READ_TRACES_KEY } from './read-trace';

/** After the last trace of a batch; shorter than any read. */
export const TRACE_FLUSH_DELAY_MS = 1_000;

let pending: ReadTrace[] = [];
let cache: StoredTraces | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> = Promise.resolve();
/** When the traces were last written (this background start), and whether a repeat's time is waiting. */
let lastWriteAt = 0;
let seenPending = false;

/**
 * A repeat of the stored trace only moves its `seen` time; that alone is
 * written at most this often, so the report's age stays close without a
 * write per poll.
 */
export const SEEN_WRITE_MS = 5 * 60_000;

async function writeBatch(batch: readonly ReadTrace[]): Promise<void> {
  // Nothing is kept before the user agrees (or after they delete their data),
  // not even in memory for a later write.
  if (!(await hasConsent())) {
    cache = null;
    return;
  }
  let stored = cache ?? (await loadStoredTraces());
  let changed = false;
  for (const trace of batch) {
    const next = mergeTrace(stored, trace);
    if (next) {
      stored = next;
      changed = true;
      continue;
    }
    const touched = touchTrace(stored, trace);
    if (touched) {
      stored = touched;
      seenPending = true;
    }
  }
  cache = stored;
  const now = Date.now();
  if (!changed && !(seenPending && now - lastWriteAt >= SEEN_WRITE_MS)) return;
  lastWriteAt = now;
  seenPending = false;
  const bounded = boundTraces(stored);
  cache = bounded;
  // Consent-gated: no trace is written before the user agrees, or after they delete their data.
  await setProviderData({ [READ_TRACES_KEY]: bounded });
}

/** Writes what has been collected. Exported for tests; the timer calls it otherwise. */
export function flushTraces(): Promise<void> {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  const batch = pending;
  pending = [];
  if (batch.length === 0) return flushing;
  flushing = flushing
    .then(() => writeBatch(batch))
    .catch((err: unknown) => {
      // The trace is a diagnostic; losing one must not surface as a failure.
      console.warn('[tokenomics] could not store read traces', err);
      cache = null;
    });
  return flushing;
}

export function collectTrace(trace: ReadTrace): void {
  pending.push(trace);
  if (timer === null) timer = setTimeout(() => void flushTraces(), TRACE_FLUSH_DELAY_MS);
}

/**
 * Forget the in-memory copy (and anything not yet written): the user deleted
 * their data, or storage was cleared under us.
 */
export function resetTraceStore(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  pending = [];
  cache = null;
  seenPending = false;
}

/** Storage changed: if the traces key was removed (or everything was cleared), drop the cache. */
export function onTraceStorageChange(changes: Record<string, { newValue?: unknown }>): void {
  const change = changes[READ_TRACES_KEY];
  if (change && change.newValue === undefined) resetTraceStore();
}

/** Sends every finished trace here; `log` also gets each one (diagnostics builds). */
export function installTraceStore(log?: (trace: ReadTrace) => void): void {
  setTraceSink((trace) => {
    log?.(trace);
    collectTrace(trace);
  });
}
