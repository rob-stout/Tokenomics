/**
 * Self-test probes that read a site from one of its own open tabs instead of
 * from the background (`--diagnostics` builds only). In Safari the
 * background's requests go out without the site's sign-in cookie, so these
 * measure which in-tab route does get it:
 *
 * - `tab.cs.<provider>`: the content script already running in the tab does
 *   the sign-in request when the background asks (tabs.sendMessage).
 * - `tab.exec.isolated.<provider>` / `tab.exec.main.<provider>`: the same
 *   request injected with scripting.executeScript in each world.
 * - `tab.none.<provider>`: no tab of that site is open.
 *
 * Like the other fetch checks, only the HTTP status and a signed-in yes/no
 * come out. The body is parsed in memory to decide yes/no and then dropped.
 */

import browser from 'webextension-polyfill';
import { describeSignIn, type SignInProbe } from './sign-in-probes';
import { cookieProbes, fetchInTab, TAB_PROBE_MESSAGE, type TabProbeAnswer, type TabProbeMessage } from './tab-probe-listener';
import { runCheck, SkipCheck, type CheckResult } from './report';

type OnResult = (result: CheckResult) => void | Promise<void>;

/** The match pattern for the tab a probe must run in: its own origin. */
export function probeTabPattern(probe: SignInProbe): string {
  return `${new URL(probe.url).origin}/*`;
}

interface ScriptingLike {
  executeScript(details: {
    target: { tabId: number };
    world?: 'ISOLATED' | 'MAIN';
    func: (...args: never[]) => unknown;
    args?: unknown[];
  }): Promise<{ result?: unknown }[]>;
}

function scripting(): ScriptingLike | null {
  return (browser as unknown as { scripting?: ScriptingLike }).scripting ?? null;
}

function describeExecResult(probe: SignInProbe, results: { result?: unknown }[]): string {
  const first = results[0];
  if (!first) return 'no result (executeScript returned no frames)';
  const value = first.result as { status?: unknown; body?: unknown; error?: unknown } | undefined | null;
  if (value === undefined || value === null) return `no value returned (result: ${value === null ? 'null' : 'undefined'})`;
  if (typeof value.error === 'string') throw new Error(value.error);
  if (typeof value.status !== 'number') return `unexpected result type: ${typeof value}`;
  return describeSignIn(value.status, probe.signedIn ? probe.signedIn(value.status, value.body) : null);
}

async function probeOneProvider(probe: SignInProbe, onResult: OnResult): Promise<void> {
  const name = probe.provider;
  let tabId: number | null = null;
  await onResult(
    await runCheck(`tab.query.${name}`, async () => {
      const tabs = await browser.tabs.query({ url: probeTabPattern(probe) });
      const usable = tabs.filter((t) => typeof t.id === 'number');
      tabId = usable[0]?.id ?? null;
      const withUrl = usable.filter((t) => typeof t.url === 'string').length;
      return `${usable.length} open, ${withUrl} with url visible`;
    }),
  );
  if (tabId === null) {
    await onResult({ name: `tab.none.${name}`, status: 'ok', detail: 'no tab of this site is open', ms: 0 });
    return;
  }
  const id: number = tabId;

  await onResult(
    await runCheck(`tab.cs.${name}`, async () => {
      const message: TabProbeMessage = { kind: TAB_PROBE_MESSAGE, provider: probe.provider };
      const answer = (await browser.tabs.sendMessage(id, message)) as TabProbeAnswer | undefined;
      if (!answer) return 'no answer (no content script listening?)';
      if ('error' in answer) throw new Error(answer.error);
      return describeSignIn(answer.status, answer.signedIn);
    }),
  );

  for (const world of ['ISOLATED', 'MAIN'] as const) {
    await onResult(
      await runCheck(`tab.exec.${world.toLowerCase()}.${name}`, async () => {
        const api = scripting();
        if (!api) throw new SkipCheck('scripting API not available here');
        const results = await api.executeScript({
          target: { tabId: id },
          world,
          func: fetchInTab as (...args: never[]) => unknown,
          args: [probe.url, probe.headers ?? null],
        });
        return describeExecResult(probe, results);
      }),
    );
  }
}

/** One line per route per provider (see the module comment). Caller gates on consent. */
export async function tabProbeChecks(onResult: OnResult): Promise<void> {
  await onResult(
    await runCheck('tab.all', async () => {
      const tabs = await browser.tabs.query({});
      const withUrl = tabs.filter((t) => typeof t.url === 'string').length;
      return `${tabs.length} tabs, ${withUrl} with url visible`;
    }),
  );
  for (const probe of cookieProbes()) await probeOneProvider(probe, onResult);
}
