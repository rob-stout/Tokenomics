/**
 * After an install or update, puts the ISOLATED-world content scripts back
 * into the tabs that were already open, for the sites the page readers
 * (Gemini, Suno: reattach.ts) don't cover.
 *
 * Why: a content script only starts with its page. After an update the copy
 * in an open tab is cut off from the new extension, so until the user
 * reloads the tab nothing re-reads on use, and ElevenLabs and Leonardo,
 * whose short-lived sign-in tokens come from that copy, stop reading at all
 * once the last token expires (seen live 2026-12-23: ElevenLabs "Not signed
 * in" two hours after a reload, fixed by reloading its tab).
 *
 * ISOLATED world only. The MAIN-world halves (Leonardo's fetch hook,
 * ChatGPT's patch) are not cut off by an update: they keep posting to the
 * page, and the new relay picks those posts up. ChatGPT's relay re-adds its
 * patch, which skips itself when the old one is there (window flag, every
 * version since 2026-05). Only on the extension's own install or update,
 * with consent and site access, and never into a tab that isn't loaded.
 *
 * Chrome and Edge only: in Safari a copy injected into a tab whose copy an
 * update cut off can't message the new background (page-reader-background.ts).
 */

/** Per site: the tab pattern (also its host permission) and the ISOLATED scripts to put back. */
export const REINJECT_TARGETS: readonly { pattern: string; files: readonly string[] }[] = [
  { pattern: 'https://claude.ai/*', files: ['content/activity-watch.js'] },
  { pattern: 'https://chatgpt.com/*', files: ['content/activity-watch.js', 'content/chatgpt-watch.js'] },
  { pattern: 'https://grok.com/*', files: ['content/activity-watch.js'] },
  { pattern: 'https://www.perplexity.ai/*', files: ['content/activity-watch.js'] },
  { pattern: 'https://www.midjourney.com/*', files: ['content/activity-watch.js'] },
  { pattern: 'https://www.udio.com/*', files: ['content/activity-watch.js'] },
  { pattern: 'https://elevenlabs.io/*', files: ['content/elevenlabs-grab.js'] },
  { pattern: 'https://app.leonardo.ai/*', files: ['content/leonardo-watch.js'] },
];

export interface ReinjectTab {
  id?: number;
  discarded?: boolean;
  status?: string;
  incognito?: boolean;
}

export interface ReinjectApi {
  tabs: { query(query: { url: string }): Promise<ReinjectTab[]> };
  permissions: { contains(permissions: { origins: string[] }): Promise<boolean> };
  scripting: {
    executeScript(details: { target: { tabId: number }; files: string[]; world: 'ISOLATED' }): Promise<unknown>;
  };
}

/** What went back in: per site, the tabs it reached. */
export interface ReinjectReport {
  pattern: string;
  tabs: number;
  failed: number;
}

/** A tab that has a page to run in. A discarded or unloaded tab gets its scripts when it loads. */
function loaded(tab: ReinjectTab): tab is ReinjectTab & { id: number } {
  return typeof tab.id === 'number' && !tab.discarded && tab.status !== 'unloaded' && !tab.incognito;
}

/** Puts each site's scripts back into its open tabs. Never rejects. */
export async function reinjectOpenTabs(api: ReinjectApi, consent: () => Promise<boolean>): Promise<ReinjectReport[]> {
  if (!(await consent().catch(() => false))) return [];
  return Promise.all(
    REINJECT_TARGETS.map(async ({ pattern, files }) => {
      const report: ReinjectReport = { pattern, tabs: 0, failed: 0 };
      if (!(await api.permissions.contains({ origins: [pattern] }).catch(() => false))) return report;
      const tabs = (await api.tabs.query({ url: pattern }).catch((): ReinjectTab[] => [])).filter(loaded);
      await Promise.all(
        tabs.map(async (tab) => {
          try {
            await api.scripting.executeScript({ target: { tabId: tab.id }, files: [...files], world: 'ISOLATED' });
            report.tabs += 1;
          } catch {
            report.failed += 1;
          }
        }),
      );
      return report;
    }),
  );
}

/** `claude.ai 1, chatgpt.com 2 (1 failed)`; sites with no tab left out. */
export function describeReinject(reports: readonly ReinjectReport[]): string {
  const parts = reports
    .filter((r) => r.tabs + r.failed > 0)
    .map((r) => `${r.pattern.replace(/^https:\/\//, '').replace(/\/\*$/, '')} ${r.tabs}${r.failed ? ` (${r.failed} failed)` : ''}`);
  return parts.length ? parts.join(', ') : 'no open tabs';
}
