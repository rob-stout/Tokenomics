/**
 * Every provider's facts (reading age, sign-in, traces, site access), from
 * the same builder as the problem report, kept fresh while Settings is open.
 * Feeds the AI Connections count, each row's status line and the provider
 * pages, so they never disagree with the report.
 */

import { useEffect, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import { buildDiagnosticsReport, type ProviderDiagnostics } from '../diagnostics-report';
import type { ProviderId } from '../types';

export type DiagnosticsById = Partial<Record<ProviderId, ProviderDiagnostics>>;

/** null until the first build lands. */
export function useDiagnostics(): DiagnosticsById | null {
  const [byId, setById] = useState<DiagnosticsById | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void buildDiagnosticsReport()
        .then((report) => {
          if (!alive) return;
          const next: DiagnosticsById = {};
          for (const p of report.providers) next[p.id] = p;
          setById(next);
        })
        .catch(() => undefined);
    load();
    const onStorage = (_changes: unknown, area: string) => {
      if (area === 'local') load();
    };
    browser.storage.onChanged.addListener(onStorage);
    // Safari site access feeds the report too.
    browser.permissions.onAdded.addListener(load);
    browser.permissions.onRemoved.addListener(load);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onStorage);
      browser.permissions.onAdded.removeListener(load);
      browser.permissions.onRemoved.removeListener(load);
    };
  }, []);
  return byId;
}
