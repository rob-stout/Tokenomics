/**
 * Safari build only: registers the MAIN-world content scripts at runtime.
 *
 * Safari honours `world: "MAIN"` on manifest content scripts only from Safari
 * 18, but on `scripting.registerContentScripts` from 16.4. The Safari app runs
 * on macOS 14 (Safari 17), so the Safari build moves those entries out of the
 * manifest (build.mjs) and the service worker registers them here instead, on
 * every Safari version. One route for all versions means a page can never get
 * a manifest copy and a registered copy, and testing on current Safari tests
 * the same code Safari 17 runs. Chrome and Edge never call this.
 *
 * Consent is unchanged: the scripts registered here are the same gated
 * MAIN-world scripts (consent-gate.ts), and their ISOLATED relays stay in the
 * manifest.
 */

import type { ExtensionTypes, Scripting } from 'webextension-polyfill';

/** The parts of a manifest `content_scripts` entry this needs. */
export interface ManifestContentScript {
  matches: string[];
  js?: string[];
  run_at?: string;
  world?: string;
}

type ScriptingApi = Pick<
  Scripting.Static,
  'getRegisteredContentScripts' | 'registerContentScripts' | 'updateContentScripts'
>;

/** The manifest's MAIN-world entries as registrations, ids taken from the file name. */
export function toRegisteredScripts(entries: ManifestContentScript[]): Scripting.RegisteredContentScript[] {
  return entries
    .filter((entry) => entry.world === 'MAIN' && entry.js?.length)
    .map((entry) => ({
      id: (entry.js?.[0] ?? '').replace(/^.*\//, '').replace(/\.js$/, ''),
      matches: entry.matches,
      js: entry.js,
      runAt: entry.run_at as ExtensionTypes.RunAt | undefined,
      // A string, not scripting.ExecutionWorld.MAIN: Safari only exposes that
      // enum object from 27.2 (MDN browser-compat-data).
      world: 'MAIN',
      persistAcrossSessions: true,
    }));
}

/**
 * Called on every service-worker start. Registrations persist across worker
 * and browser restarts, so re-registering a known id would throw. A known id
 * is only updated when its definition changed (an extension update), since
 * the worker wakes every few minutes.
 */
export async function registerMainWorldScripts(
  scripts: Scripting.RegisteredContentScript[],
  scripting: ScriptingApi,
): Promise<void> {
  if (scripts.length === 0) return;
  const registered = new Map((await scripting.getRegisteredContentScripts()).map((s) => [s.id, s]));
  // WebKit reports `world` back in lower case ("main") although it was given
  // "MAIN" (WebExtensionAPIScriptingCocoa.mm toWebAPI), so compare it
  // case-insensitively or every start would look like a changed definition.
  const shape = (s: Scripting.RegisteredContentScript) =>
    JSON.stringify([s.matches, s.js, s.runAt, s.world?.toUpperCase()]);
  const changed = scripts.filter((s) => {
    const current = registered.get(s.id);
    return current !== undefined && shape(current) !== shape(s);
  });
  const fresh = scripts.filter((s) => !registered.has(s.id));
  if (changed.length > 0) await scripting.updateContentScripts(changed);
  if (fresh.length === 0) return;
  try {
    await scripting.registerContentScripts(fresh);
  } catch (err) {
    // Two worker wakes can race between the check above and this call. If the
    // other one registered them, that's the state we wanted.
    const now = new Set((await scripting.getRegisteredContentScripts()).map((s) => s.id));
    if (!fresh.every((s) => now.has(s.id))) throw err;
  }
}
