/**
 * The last read traces, kept in `storage.local` under one key, and the read
 * API for pages (the diagnostics report).
 *
 * Writes come only from the background (read-trace-store.ts). They are
 * consent-gated like every reading (setProviderData), so "Stop reading and
 * delete my data" (storage.local.clear) removes them and nothing writes them
 * back afterwards.
 */

import browser from 'webextension-polyfill';
import { sanitizeStoredTraces, traceRecords, type ReadTrace, type StoredTraces, type TraceRecords, type TraceSubject } from './read-trace-core';

export type { ReadTrace, TraceOutcome, TraceRecords, TraceStep, TraceSubject } from './read-trace-core';
export { traceRecords } from './read-trace-core';

export const READ_TRACES_KEY = 'readTraces';

export async function loadStoredTraces(): Promise<StoredTraces> {
  const items = await browser.storage.local.get(READ_TRACES_KEY);
  return sanitizeStoredTraces(items[READ_TRACES_KEY]);
}

/** The last trace per provider (and `mac-sync`), whatever its outcome. */
export async function getLastTraces(): Promise<Partial<Record<TraceSubject, ReadTrace>>> {
  return (await loadStoredTraces()).last;
}

/** Last, last attempted and last failed trace per provider (and `mac-sync`). */
export async function getTraceRecords(): Promise<Partial<Record<TraceSubject, TraceRecords>>> {
  return traceRecords(await loadStoredTraces());
}

/** The last failed trace per provider, however many reads (ok or not attempted) came after it. */
export async function getLastFailedTraces(): Promise<Partial<Record<TraceSubject, ReadTrace>>> {
  const out: Partial<Record<TraceSubject, ReadTrace>> = {};
  for (const [subject, r] of Object.entries(await getTraceRecords()) as [TraceSubject, TraceRecords][]) {
    if (r.failed) out[subject] = r.failed;
  }
  return out;
}

/** Deletes the stored traces (storage.local.clear also does). */
export async function clearTraces(): Promise<void> {
  await browser.storage.local.remove(READ_TRACES_KEY);
}
