/**
 * Puts the page readers' content scripts (Gemini, Suno) back into a tab whose
 * copy is missing or cut off.
 *
 * Why: a content script only starts with its page. After an install, update
 * or reload of the extension the copy in an open tab is cut off from the new
 * extension (or was never there), so nothing is read until the user reloads
 * the tab (seen live in Safari, 2026-12-21).
 *
 * Only on evidence: a tab is injected into only after it failed to answer a
 * "read now" (page-readers.ts `heal`), never on a blind sweep. A browser
 * launch, where every tab already has its manifest copy, injects nothing.
 * The copies guard themselves too (one per page per world; see the content
 * scripts), but Safari may run injected and manifest copies in different
 * worlds, so the probe is what keeps a live tab from getting a second copy.
 *
 * Safari build only: Chrome and Edge would need the `scripting` permission,
 * which only the Safari build declares. Pure apart from the APIs passed in.
 */

import { errorLabel } from './page-readers';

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

export interface ReattachApi {
  permissions: { contains(permissions: { origins: string[] }): Promise<boolean> };
  scripting: {
    executeScript(details: { target: { tabId: number }; files: string[]; world: 'ISOLATED' | 'MAIN' }): Promise<unknown>;
  };
}

/** How each script's injection went, e.g. `gemini-main ok, gemini-watch failed (…)`. */
export interface InjectReport {
  /** True when every script went in. */
  ok: boolean;
  scripts: { file: string; error?: string }[];
}

/** Whether the browser lets us use the site (Safari grants sites one at a time). Never prompts. */
export function hasAccess(api: ReattachApi, pattern: string): Promise<boolean> {
  return api.permissions.contains({ origins: [pattern] }).catch(() => false);
}

/**
 * Injects one site's scripts into one tab, each on its own: a MAIN-world
 * injection that throws (older Safari) must not keep the relay out. Never
 * rejects.
 */
export async function injectInto(api: ReattachApi, pattern: string, tabId: number): Promise<InjectReport> {
  const target = REATTACH_TARGETS.find((t) => t.pattern === pattern);
  if (!target) return { ok: false, scripts: [{ file: '?', error: 'not a page reader' }] };
  const scripts: InjectReport['scripts'] = [];
  for (const { files, world } of target.scripts) {
    const file = (files[0] ?? '').replace(/^.*\//, '').replace(/\.js$/, '');
    try {
      await api.scripting.executeScript({ target: { tabId }, files, world });
      scripts.push({ file });
    } catch (err) {
      scripts.push({ file, error: errorLabel(err) });
    }
  }
  return { ok: scripts.every((s) => s.error === undefined), scripts };
}

/** `gemini-main ok, gemini-watch failed (Error: …)`. */
export function describeInject(report: InjectReport): string {
  return report.scripts.map((s) => (s.error ? `${s.file} failed (${s.error})` : `${s.file} ok`)).join(', ');
}

/**
 * One injection at a time per tab: two triggers (Refresh and the stale
 * check, say) that both find a tab silent share the first one's work.
 */
export function oneInjectionPerTab(
  inject: (pattern: string, tabId: number) => Promise<InjectReport>,
): (pattern: string, tabId: number) => Promise<InjectReport> {
  const running = new Map<number, Promise<InjectReport>>();
  return (pattern, tabId) => {
    const current = running.get(tabId);
    if (current) return current;
    const started = inject(pattern, tabId).finally(() => running.delete(tabId));
    running.set(tabId, started);
    return started;
  };
}
