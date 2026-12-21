/**
 * Re-attaches the page readers (Gemini, Suno) to tabs that were already open
 * when the extension was installed, updated or turned back on.
 *
 * Why: a content script only starts with its page. After an update the copy
 * in an open tab is cut off from the new extension, and on a first install
 * there is no copy at all, so nothing is read until the user reloads the tab
 * (seen live in Safari, 2026-12-21). This injects the same files the
 * manifest (and, for Gemini's MAIN-world half, main-world-scripts.ts) would.
 *
 * Double copies: each script guards itself (one copy per page per world).
 * The MAIN-world guard sits on the page's own window, which outlives an
 * update, so an older MAIN copy that is still running keeps the new one from
 * starting; the fresh ISOLATED relay talks to it with the same tag, and the
 * cut-off old relay can no longer reach the extension. So at most one MAIN
 * copy reads and at most one live relay forwards: no double posts, and
 * "read now" matches answers by id, so there's nothing to deadlock on.
 *
 * Safari build only, for now: Chrome and Edge would need the `scripting`
 * permission, which only the Safari build declares. Pure apart from the APIs
 * passed in, so the selection logic runs under node tests.
 */

import { errorLabel, type PageReaderTab } from './page-readers';

export interface ReattachScript {
  files: string[];
  world: 'ISOLATED' | 'MAIN';
}

/** Per site: the tab pattern (also its host permission) and what to inject, in order. */
export const REATTACH_TARGETS: readonly { pattern: string; scripts: readonly ReattachScript[] }[] = [
  {
    pattern: 'https://gemini.google.com/*',
    scripts: [
      { files: ['content/gemini-main.js'], world: 'MAIN' },
      { files: ['content/gemini-watch.js'], world: 'ISOLATED' },
    ],
  },
  { pattern: 'https://suno.com/*', scripts: [{ files: ['content/suno-watch.js'], world: 'ISOLATED' }] },
];

export interface ReattachTab extends PageReaderTab {
  status?: string;
}

export interface ReattachApi {
  tabs: { query(query: { url: string }): Promise<ReattachTab[]> };
  permissions: { contains(permissions: { origins: string[] }): Promise<boolean> };
  scripting: {
    executeScript(details: { target: { tabId: number }; files: string[]; world: 'ISOLATED' | 'MAIN' }): Promise<unknown>;
  };
}

export type ReattachResult =
  | { pattern: string; result: 'no-access' }
  | { pattern: string; result: 'query-failed'; error: string }
  | { pattern: string; tabId: number; result: 'attached' }
  | { pattern: string; tabId: number; result: 'failed'; error: string };

/**
 * Tabs worth injecting into: not private (never read), not discarded (no
 * page to run in) and not still loading (the browser injects those itself
 * when they finish).
 */
export function tabsToReattach(tabs: readonly ReattachTab[]): number[] {
  return tabs
    .filter((t) => t.incognito !== true && t.discarded !== true && t.status !== 'loading')
    .map((t) => t.id)
    .filter((id): id is number => typeof id === 'number');
}

/**
 * Injects into every matching open tab the browser lets us use. A site
 * without access is skipped without asking (Safari grants sites one at a
 * time and must never prompt from here). Never rejects.
 */
export async function reattachPageReaders(api: ReattachApi): Promise<ReattachResult[]> {
  const results: ReattachResult[] = [];
  for (const { pattern, scripts } of REATTACH_TARGETS) {
    if (!(await api.permissions.contains({ origins: [pattern] }).catch(() => false))) {
      results.push({ pattern, result: 'no-access' });
      continue;
    }
    let tabs: ReattachTab[];
    try {
      tabs = await api.tabs.query({ url: pattern });
    } catch (err) {
      results.push({ pattern, result: 'query-failed', error: errorLabel(err) });
      continue;
    }
    for (const tabId of tabsToReattach(tabs)) {
      try {
        for (const { files, world } of scripts) await api.scripting.executeScript({ target: { tabId }, files, world });
        results.push({ pattern, tabId, result: 'attached' });
      } catch (err) {
        results.push({ pattern, tabId, result: 'failed', error: errorLabel(err) });
      }
    }
  }
  return results;
}

/** `gemini.google.com tab 12 attached; suno.com no-access`, for the self-test log. */
export function describeReattach(results: readonly ReattachResult[]): string {
  if (results.length === 0) return 'nothing to do';
  return results
    .map((r) => {
      const site = r.pattern.replace(/^https:\/\//, '').replace(/\/\*$/, '');
      if (r.result === 'no-access' || r.result === 'query-failed') {
        return `${site} ${r.result}${r.result === 'query-failed' ? ` (${r.error})` : ''}`;
      }
      return `${site} tab ${r.tabId} ${r.result}${r.result === 'failed' ? ` (${r.error})` : ''}`;
    })
    .join('; ');
}

/** storage.session marker: this browser session's background already re-attached. */
export const REATTACHED_KEY = 'tokenomicsPageReadersReattached';

export interface SessionLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/**
 * Re-attaches once per browser session (storage.session is emptied when the
 * extension is reloaded, updated, turned off or the browser quits), not on
 * every wake of Safari's non-persistent background, which wakes each minute.
 * Without storage.session it does nothing here; install/update still runs it.
 */
export async function reattachOncePerSession(
  session: SessionLike | null,
  run: () => Promise<ReattachResult[]>,
): Promise<ReattachResult[] | null> {
  if (!session) return null;
  if ((await session.get(REATTACHED_KEY))[REATTACHED_KEY] === true) return null;
  // Marked first: two wakes racing here would at worst both run, which the
  // scripts' own guards make harmless.
  await session.set({ [REATTACHED_KEY]: true });
  return run();
}
