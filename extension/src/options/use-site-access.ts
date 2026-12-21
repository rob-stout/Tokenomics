/**
 * Safari site access for the AI Connections rows. Safari grants sites one at
 * a time; a provider whose sites aren't all allowed gets an Allow button on
 * its row, the same ask (and the same re-check) as the popup's empty state.
 * Outside the Safari build every provider is 'ok' and nothing is asked.
 */

import { useEffect, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import { missingOrigins, PROVIDER_ORIGINS, SAFARI_BUILD } from '../site-access';
import type { ProviderId } from '../types';
import type { RowAccess } from './options-logic';

type Missing = Partial<Record<ProviderId, string[]>>;

async function loadMissing(): Promise<Missing> {
  const providers = Object.keys(PROVIDER_ORIGINS) as ProviderId[];
  const results = await Promise.all(providers.map((p) => missingOrigins(p, browser.permissions)));
  const out: Missing = {};
  providers.forEach((p, i) => {
    if ((results[i] ?? []).length > 0) out[p] = results[i];
  });
  return out;
}

export function useSiteAccess(): { access: (id: ProviderId) => RowAccess; allow: (id: ProviderId) => void } {
  const [missing, setMissing] = useState<Missing>({});
  // We asked, and Safari still says no (the user denied it before).
  const [blocked, setBlocked] = useState<ReadonlySet<ProviderId>>(new Set());

  useEffect(() => {
    if (!SAFARI_BUILD) return;
    const load = () => void loadMissing().then(setMissing);
    load();
    // Also covers grants made in Safari's own prompt or settings while the page is open.
    browser.permissions.onAdded.addListener(load);
    browser.permissions.onRemoved.addListener(load);
    return () => {
      browser.permissions.onAdded.removeListener(load);
      browser.permissions.onRemoved.removeListener(load);
    };
  }, []);

  const access = (id: ProviderId): RowAccess =>
    (missing[id] ?? []).length === 0 ? 'ok' : blocked.has(id) ? 'blocked' : 'missing';

  // Called straight from the click: Safari only shows its prompt during a user
  // gesture, so nothing may be awaited before `request`.
  const allow = (id: ProviderId) => {
    const origins = missing[id] ?? [];
    if (origins.length === 0) return;
    void browser.permissions
      .request({ origins })
      .catch(() => false)
      .then(async () => {
        // Re-check instead of trusting the answer: Safari resolves `true` without
        // asking for a site the user already set to Deny.
        const stillMissing = await missingOrigins(id, browser.permissions);
        setMissing((prev) => ({ ...prev, [id]: stillMissing }));
        setBlocked((prev) => {
          const next = new Set(prev);
          if (stillMissing.length > 0) next.add(id);
          else next.delete(id);
          return next;
        });
      });
  };

  return { access, allow };
}
