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
import { applyVisibilityToggleFresh } from './options-logic';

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

/**
 * `loaded` is false until storage has answered; toggles are ignored until
 * then (the switches show as unavailable), and each save starts from what
 * storage holds at that moment, so neither an early click nor a stale page
 * can write the other providers' settings away.
 */
export function useProviderVisibility(): {
  visibility: VisibilityMap;
  loaded: boolean;
  toggle: (id: ProviderId, enabled: boolean) => void;
} {
  const [visibility, setVisibility] = useState<VisibilityMap>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void loadVisibility().then((map) => {
      setVisibility(map);
      setLoaded(true);
    });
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
    if (!loaded) return;
    // Optimistic update first, then async persist + bridge send.
    setVisibility((prev) => ({ ...prev, [id]: { enabled, lastChangedAt: new Date().toISOString() } }));
    void applyVisibilityToggleFresh(id, enabled, loadVisibility, saveVisibility).then(setVisibility);
  };

  return { visibility, loaded, toggle };
}
