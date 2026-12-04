/**
 * What the toolbar badge shows. Pure, so the rules are testable without the
 * browser: only providers the user can see, signed in, and with readings whose
 * window hasn't reset since they were taken.
 */

import type { ProviderVisibilitySetting } from './bridge-types';
import { effectiveUtilization, type ProviderUsageSnapshot } from './snapshot';
import type { ProviderId } from './types';

export function pickBadgeValue(args: {
  pinned: ProviderId | null;
  snapshots: Partial<Record<ProviderId, ProviderUsageSnapshot>>;
  visibility: Record<string, ProviderVisibilitySetting>;
  signedOut: ReadonlySet<ProviderId>;
  now: number;
}): number | null {
  const { pinned, snapshots, visibility, signedOut, now } = args;
  const shown = new Map<ProviderId, number>();
  for (const [id, snap] of Object.entries(snapshots) as [ProviderId, ProviderUsageSnapshot | undefined][]) {
    if (!snap || signedOut.has(id) || visibility[id]?.enabled === false) continue;
    const value = Math.round(effectiveUtilization(snap.shortWindow, snap.capturedAt, now));
    if (Number.isFinite(value)) shown.set(id, value);
  }
  if (pinned) return shown.get(pinned) ?? null;
  return shown.size > 0 ? Math.max(...shown.values()) : null;
}
