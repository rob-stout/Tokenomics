/**
 * The self-test's running log in `storage.local`. A CryptoKey step can freeze
 * the whole Safari extension process, page included, so nothing on screen
 * survives; each finished line is written here before the next step starts,
 * and the page shows the stopped run's lines the next time it opens. Cleared
 * when a run finishes. Only bundled into `--diagnostics` builds.
 *
 * Storage is injected, so this runs under node tests.
 */

export const PROGRESS_STORAGE_KEY = 'tokenomicsSelfTestProgress';

/** The subset of a storage area this module uses. */
export interface ProgressArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

function linesFrom(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((l): l is string => typeof l === 'string') : [];
}

/** Starts a run's log with its first line, replacing any earlier log. */
export async function startProgress(area: ProgressArea, firstLine: string): Promise<void> {
  await area.set({ [PROGRESS_STORAGE_KEY]: [firstLine] });
}

/** Appends a finished line. Callers await it before the next step. */
export async function appendProgress(area: ProgressArea, line: string): Promise<void> {
  const lines = linesFrom((await area.get(PROGRESS_STORAGE_KEY))[PROGRESS_STORAGE_KEY]);
  await area.set({ [PROGRESS_STORAGE_KEY]: [...lines, line] });
}

export async function clearProgress(area: ProgressArea): Promise<void> {
  await area.remove(PROGRESS_STORAGE_KEY);
}

/** A run that never finished, as lines to print above the new run, or [] if there is none. */
export async function previousRunReport(area: ProgressArea): Promise<string[]> {
  const lines = linesFrom((await area.get(PROGRESS_STORAGE_KEY))[PROGRESS_STORAGE_KEY]);
  const last = lines[lines.length - 1];
  if (last === undefined) return [];
  return [`Previous run stopped after: ${last}`, ...lines.map((l) => `  ${l}`), ''];
}
