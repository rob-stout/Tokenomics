/**
 * Two live copies of a page reader's scripts can exist in one Safari tab
 * (an injected copy may run in another world than the manifest's), and each
 * relays the same reading moments apart. The background stores it once.
 *
 * In memory only: duplicates arrive milliseconds apart, while the background
 * is awake. A reading that repeats later (same numbers, a new timer read) is
 * stored again so its freshness moves on. Two copies polling on their own
 * unaligned timers (a released 1.1.5 copy beside a new one) are not caught.
 */

export const DUPLICATE_WINDOW_MS = 30_000;

const recent = new Map<string, { key: string; at: number }>();

/** The reading without its capture time, which differs between copies. */
function readingKey(value: unknown): string {
  return JSON.stringify(value, (k, v: unknown) => (k === 'capturedAt' ? undefined : v));
}

/** True when `source`'s last stored reading was this one, within the window. */
export function isDuplicateReading(source: string, value: unknown, now: number = Date.now()): boolean {
  const last = recent.get(source);
  return last !== undefined && last.key === readingKey(value) && now - last.at >= 0 && now - last.at < DUPLICATE_WINDOW_MS;
}

/**
 * Remembers a reading once it has been stored: one whose store failed must
 * not make the next identical reading look like a duplicate.
 */
export function rememberReading(source: string, value: unknown, now: number = Date.now()): void {
  recent.set(source, { key: readingKey(value), at: now });
}

/** Tests only. */
export function resetDuplicateReadingsForTests(): void {
  recent.clear();
}
