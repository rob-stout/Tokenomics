/**
 * Pure business logic for the options page — no DOM, no browser APIs.
 * Extracted so unit tests can import without pulling in webextension-polyfill.
 */

import type { ProviderOrderSetting, ProviderVisibilitySetting } from '../bridge-types';
import { stampUserOrder } from '../provider-order';
import { scheduleBridgeSend, type BridgeSendReason } from '../bridge';
import type { ProviderId } from '../types';
import { toWireDate } from '../wire-date';
import type { ProviderDiagnostics } from '../diagnostics-report';

/** Raw chrome.storage.local.set wrapper — injected so tests can mock it. */
export type StorageSetter = (
  map: Record<string, ProviderVisibilitySetting>,
) => Promise<void>;

/** Bridge send trigger — injected so tests can count invocations without needing to spy on bundled exports. */
export type BridgeSender = (reason: BridgeSendReason) => void;

/**
 * Toggle a single provider's enabled state. Writes the updated map using
 * the provided storage setter and schedules a bridge send so the Mac app
 * stays in sync.
 *
 * `sendBridge` defaults to `scheduleBridgeSend` from bridge.ts so callers
 * in production don't need to pass it. Tests inject a spy instead.
 *
 * Returns the updated visibility map.
 */
export async function applyVisibilityToggle(
  providerId: ProviderId,
  enabled: boolean,
  existingMap: Record<string, ProviderVisibilitySetting>,
  setStorage: StorageSetter,
  sendBridge: BridgeSender = scheduleBridgeSend,
): Promise<Record<string, ProviderVisibilitySetting>> {
  const updated: Record<string, ProviderVisibilitySetting> = {
    ...existingMap,
    [providerId]: {
      enabled,
      // Whole seconds, like the Mac writes them, so same-second stamps compare equal.
      lastChangedAt: toWireDate(Date.now()) ?? new Date().toISOString(),
    },
  };
  await setStorage(updated);
  sendBridge('settings');
  return updated;
}

/**
 * Save a user reorder: stamp it (so it beats an older Mac order), store it, and
 * schedule a bridge send. Returns the stored setting.
 */
export async function applyOrderChange(
  order: readonly ProviderId[],
  previous: ProviderOrderSetting | undefined,
  setStorage: (setting: ProviderOrderSetting) => Promise<void>,
  sendBridge: BridgeSender = scheduleBridgeSend,
): Promise<ProviderOrderSetting> {
  const setting = stampUserOrder(order, previous);
  await setStorage(setting);
  sendBridge('settings');
  return setting;
}

/**
 * A provider's one-line status for its settings page: when it was last read
 * and anything holding reads up. Built from the same per-provider facts as
 * the problem report, so the two never disagree.
 */
export function providerStatusLine(p: ProviderDiagnostics): string {
  const parts: string[] = [];
  if (p.readingAge) {
    parts.push(p.readBy === 'mac-app' ? `Last read ${p.readingAge} by the Mac app` : `Last read ${p.readingAge}`);
  } else {
    parts.push(p.readBy === 'mac-app' ? 'Read by the Mac app, no reading yet' : 'Not read yet');
  }
  if (p.signedOut) parts.push('Signed out');
  if (p.backoffActive) parts.push('Waiting after a rate limit');
  // The last try failed: name the step, so the line says where (one short clause).
  const failed = p.lastRead && !p.lastRead.ok ? p.lastRead.steps.find((s) => s.ok === false) : undefined;
  if (failed) parts.push(`Last try failed at ${failed.step} (${failed.result})`);
  return parts.join(' · ');
}

/** The view a settings route returns focus to: the row that opened it. */
export type SettingsRoute =
  | { kind: 'home' }
  | { kind: 'provider'; id: ProviderId }
  | { kind: 'textSize' }
  | { kind: 'about' }
  | { kind: 'report' };

/** `data-nav` key of the row that opens `route`, for putting focus back on it. */
export function navKeyFor(route: SettingsRoute): string | null {
  switch (route.kind) {
    case 'home':
      return null;
    case 'provider':
      return `provider:${route.id}`;
    default:
      return route.kind;
  }
}
