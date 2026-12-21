/**
 * Provider show/hide state for the settings page. Both the list and a
 * provider's detail use it, so a toggle in either goes through the same
 * stamped save + bridge send (applyVisibilityToggle) and syncs to the Mac
 * exactly as before.
 */

import { useEffect, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import type { ProviderVisibilitySetting } from '../bridge-types';
import type { ProviderId } from '../types';
import { applyVisibilityToggle } from './options-logic';

type VisibilityMap = Record<string, ProviderVisibilitySetting>;

async function loadVisibility(): Promise<VisibilityMap> {
  const result = await browser.storage.local.get('providerVisibility');
  const raw = result['providerVisibility'];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as VisibilityMap;
  }
  return {};
}

async function saveVisibility(map: VisibilityMap): Promise<void> {
  await browser.storage.local.set({ providerVisibility: map });
}

/** Default to shown when no entry exists. */
export function isShown(visibility: VisibilityMap, id: ProviderId): boolean {
  return visibility[id]?.enabled ?? true;
}

export function useProviderVisibility(): [VisibilityMap, (id: ProviderId, enabled: boolean) => void] {
  const [visibility, setVisibility] = useState<VisibilityMap>({});

  useEffect(() => {
    void loadVisibility().then(setVisibility);
    // Live storage updates (Mac app may sync visibility while the page is open).
    const handler = (changes: Record<string, browser.Storage.StorageChange>, area: string) => {
      if (area !== 'local' || !('providerVisibility' in changes)) return;
      const next = changes['providerVisibility']?.newValue as VisibilityMap | undefined;
      if (next) setVisibility(next);
    };
    browser.storage.onChanged.addListener(handler);
    return () => browser.storage.onChanged.removeListener(handler);
  }, []);

  const toggle = (id: ProviderId, enabled: boolean) => {
    // Optimistic update first, then async persist + bridge send.
    setVisibility((prev) => ({ ...prev, [id]: { enabled, lastChangedAt: new Date().toISOString() } }));
    void applyVisibilityToggle(id, enabled, visibility, saveVisibility).then(setVisibility);
  };

  return [visibility, toggle];
}
