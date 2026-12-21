/**
 * Two live copies of a page reader's scripts can exist in one Safari tab
 * (an injected copy may run in another world than the manifest's), and each
 * relays the same reading moments apart. The background stores it once.
 *
 * In memory only: duplicates arrive milliseconds apart, while the background
 * is awake. A reading that repeats later (same numbers, a new timer read) is
 * stored again so its freshness moves on.
 */

export const DUPLICATE_WINDOW_MS = 30_000;

const recent = new Map<string, { key: string; at: number }>();

/** The reading without its capture time, which differs between copies. */
function readingKey(value: unknown): string {
  return JSON.stringify(value, (k, v: unknown) => (k === 'capturedAt' ? undefined : v));
}

/** True when `source` sent the same reading within the window (and remembers this one). */
export function isDuplicateReading(source: string, value: unknown, now: number = Date.now()): boolean {
  const key = readingKey(value);
  const last = recent.get(source);
  recent.set(source, { key, at: now });
  return last !== undefined && last.key === key && now - last.at >= 0 && now - last.at < DUPLICATE_WINDOW_MS;
}

/** Tests only. */
export function resetDuplicateReadingsForTests(): void {
  recent.clear();
}
