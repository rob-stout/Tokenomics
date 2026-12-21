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
import { sanitizeStoredTraces, type ReadTrace, type StoredTraces, type TraceSubject } from './read-trace-core';

export type { ReadTrace, TraceStep, TraceSubject } from './read-trace-core';

export const READ_TRACES_KEY = 'readTraces';

export async function loadStoredTraces(): Promise<StoredTraces> {
  const items = await browser.storage.local.get(READ_TRACES_KEY);
  return sanitizeStoredTraces(items[READ_TRACES_KEY]);
}

/** The last trace per provider (and `mac-sync`), whatever its outcome. */
export async function getLastTraces(): Promise<Partial<Record<TraceSubject, ReadTrace>>> {
  return (await loadStoredTraces()).last;
}

/**
 * The last failed trace per provider: the last trace when it failed, else
 * the failure kept from before the success that followed it.
 */
export async function getLastFailedTraces(): Promise<Partial<Record<TraceSubject, ReadTrace>>> {
  const { last, failed } = await loadStoredTraces();
  const out: Partial<Record<TraceSubject, ReadTrace>> = { ...failed };
  for (const [subject, trace] of Object.entries(last) as [TraceSubject, ReadTrace][]) {
    if (!trace.ok) out[subject] = trace;
  }
  return out;
}

/** Deletes the stored traces (storage.local.clear also does). */
export async function clearTraces(): Promise<void> {
  await browser.storage.local.remove(READ_TRACES_KEY);
}
