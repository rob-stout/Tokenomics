/**
 * Refresh for the page readers (Gemini app, Suno). Their usage can only be
 * read from inside the site's own tab (session tokens the background doesn't
 * have), so the background can't re-read them itself. Instead, on Refresh it
 * asks the script already running in each open tab to read now, and waits a
 * few seconds for them.
 *
 * Why not rely on the tab's own timer: browsers throttle or suspend timers in
 * background tabs (Safari especially), so a reading could sit minutes old.
 * A runtime message is delivered as an event, not a timer.
 *
 * Pure apart from the tabs API passed in, so it can be tested. Imported by
 * content scripts too (for the message guard), so it must not import the
 * browser polyfill.
 */

import { withTimeout } from './timeout';

/** Background → page reader's ISOLATED content script: read now. */
export interface PageReadRequest {
  kind: 'PAGE_READ_NOW';
}

/** The content script's answer once its read (if any) has reached the background. */
export interface PageReadDone {
  kind: 'PAGE_READ_DONE';
}

export function isPageReadRequest(message: unknown): message is PageReadRequest {
  return (message as { kind?: unknown } | null | undefined)?.kind === 'PAGE_READ_NOW';
}

/** Tabs of the page-reader sites (match the manifest's content_scripts). */
export const PAGE_READER_TAB_PATTERNS = ['https://gemini.google.com/*', 'https://suno.com/*'] as const;

/**
 * How long Refresh waits for one tab. The in-page request normally takes
 * well under 2 s; a tab that is suspended or has no listener must not hold
 * the spinner.
 */
export const PAGE_READ_TIMEOUT_MS = 6_000;

export interface PageReaderTab {
  id?: number;
  incognito?: boolean;
  discarded?: boolean;
}

export interface PageReaderTabsApi {
  query(query: { url: string }): Promise<PageReaderTab[]>;
  sendMessage(tabId: number, message: PageReadRequest): Promise<unknown>;
}

export interface PageReadSummary {
  /** Tabs asked to read. */
  asked: number;
  /** Tabs that answered in time. */
  answered: number;
}

/**
 * Asks every open page-reader tab to read now and resolves when all have
 * answered or timed out. Never rejects: a dead tab is not a failed refresh.
 * Private windows are left out (their usage is never read), and discarded
 * tabs have no script running to answer.
 */
export async function askPageReadersToReadNow(
  tabs: PageReaderTabsApi,
  timeoutMs: number = PAGE_READ_TIMEOUT_MS,
): Promise<PageReadSummary> {
  const found = await Promise.all(
    PAGE_READER_TAB_PATTERNS.map((url) => tabs.query({ url }).catch((): PageReaderTab[] => [])),
  );
  const tabIds = found
    .flat()
    .filter((t) => t.incognito !== true && t.discarded !== true)
    .map((t) => t.id)
    .filter((id): id is number => typeof id === 'number');
  const request: PageReadRequest = { kind: 'PAGE_READ_NOW' };
  const results = await Promise.allSettled(
    tabIds.map((tabId) => withTimeout('page read', timeoutMs, () => tabs.sendMessage(tabId, request))),
  );
  const answered = results.filter(
    (r) => r.status === 'fulfilled' && (r.value as Partial<PageReadDone> | undefined)?.kind === 'PAGE_READ_DONE',
  ).length;
  return { asked: tabIds.length, answered };
}
