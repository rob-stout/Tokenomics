/**
 * One running copy of a MAIN-world page reader per page, newest wins.
 *
 * The MAIN-world script lives in the page itself, so a copy outlives an
 * extension update (its ISOLATED relay is cut off, the copy is not). A guard
 * on the page's window keeps a second copy from starting; a version in that
 * guard lets a newer build take over from an older copy, which stops when
 * it sees the newer one announce itself. Copies from before versioning set
 * the guard to `true` and don't listen: a newer copy still starts (so
 * Refresh works without a reload), and the legacy copy's own timer keeps
 * posting until the tab reloads; the background stores such duplicates once.
 *
 * Pure: no browser APIs, so it can be bundled into MAIN-world scripts and tested.
 */

/** Raise when a MAIN-world script's page protocol changes (READ_NOW was added in 2). */
export const GEMINI_MAIN_VERSION = 2;

/** Whether this copy should start, given what the page's guard holds. */
export function mainGuardStarts(existing: unknown, mine: number): boolean {
  return !(typeof existing === 'number' && existing >= mine);
}

/** The version a newer copy announced in a window message for `tag`, or null. */
export function takeoverVersion(data: unknown, tag: string): number | null {
  const d = data as { tag?: unknown; kind?: unknown; version?: unknown } | null | undefined;
  if (!d || d.tag !== tag || d.kind !== 'MAIN_TAKEOVER') return null;
  return typeof d.version === 'number' && Number.isFinite(d.version) ? d.version : null;
}
