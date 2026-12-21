import { useEffect, useRef, useState } from 'preact/hooks';
import type { ProviderId } from '../../types';
import { REFRESH_TURN_MS, rotationDegrees, settleDurationMs } from '../popup-logic';
import { DisplayModeMenu } from './DisplayModeMenu';
import { IconGear, IconRefresh, REFRESH_SPIN_ORIGIN } from './icons';

interface Props {
  lastSynced: Date | null;
  /** Shown in place of the sync time, e.g. which providers a refresh couldn't read. */
  notice?: string | null;
  isLoading: boolean;
  onRefresh: () => void;
  onSettings: () => void;
  visibleProviders: readonly ProviderId[];
  pinnedProvider: ProviderId | null;
  onSetSmart: () => void;
  onTogglePin: (provider: ProviderId) => void;
}

function formatSyncText(lastSynced: Date | null, now: number): string {
  if (!lastSynced) return 'Not yet synced';
  const elapsedSec = Math.max(0, (now - lastSynced.getTime()) / 1000);
  if (elapsedSec < 60) return 'Updated just now';
  const minutes = Math.floor(elapsedSec / 60);
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `Updated ${hours}h ago`;
  }
  return `Updated ${minutes}m ago`;
}

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Spins the refresh arrow clockwise while a refresh runs, then lets it finish
 * the turn it's on and ease to rest upright. A refresh can take seconds in
 * Safari, so a fixed one-turn spin ended long before the refresh did.
 *
 * Returns the icon ref plus `startFromClick`, which the click calls directly so
 * even a refresh too quick to render as loading still shows a full turn.
 */
function useRefreshSpin(isLoading: boolean) {
  const iconRef = useRef<HTMLSpanElement>(null);
  const motion = useRef<{ kind: 'spin' | 'settle'; animation: Animation } | null>(null);
  const loading = useRef(isLoading);
  loading.current = isLoading;
  const clickCheck = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The arrow's angle right now, read off the screen so a new animation always
  // picks up exactly where the last one left it (no jump either way).
  const currentAngle = (el: HTMLElement) => rotationDegrees(getComputedStyle(el).transform);

  const start = () => {
    const el = iconRef.current;
    if (!el || motion.current?.kind === 'spin' || prefersReducedMotion()) return;
    const from = currentAngle(el);
    motion.current?.animation.cancel();
    motion.current = {
      kind: 'spin',
      animation: el.animate(
        [{ transform: `rotate(${from}deg)` }, { transform: `rotate(${from + 360}deg)` }],
        { duration: REFRESH_TURN_MS, iterations: Infinity, easing: 'linear' },
      ),
    };
  };

  const settle = () => {
    const el = iconRef.current;
    if (!el || motion.current?.kind !== 'spin') return;
    const from = currentAngle(el);
    motion.current.animation.cancel();
    // No fill: when it ends the arrow drops back to its unrotated style, which
    // is the same upright pose as 360°.
    const animation = el.animate(
      [{ transform: `rotate(${from}deg)` }, { transform: 'rotate(360deg)' }],
      { duration: settleDurationMs(from), easing: 'ease-out' },
    );
    motion.current = { kind: 'settle', animation };
    animation.onfinish = () => {
      if (motion.current?.animation === animation) motion.current = null;
    };
  };

  // Runs after every render, not just when isLoading changes: if loading
  // flipped on and off between renders, or the click spun the arrow without a
  // refresh starting, the next render still stops it. Both calls are no-ops
  // when there's nothing to do, so re-renders are harmless.
  useEffect(() => {
    if (isLoading) start();
    else settle();
  });

  // If a click's refresh never shows up as loading (on and off before a
  // render, so nothing re-renders), stop after the first turn anyway.
  const startFromClick = () => {
    start();
    if (clickCheck.current !== null) clearTimeout(clickCheck.current);
    clickCheck.current = setTimeout(() => {
      clickCheck.current = null;
      if (!loading.current) settle();
    }, REFRESH_TURN_MS);
  };

  useEffect(
    () => () => {
      if (clickCheck.current !== null) clearTimeout(clickCheck.current);
      motion.current?.animation.cancel();
    },
    [],
  );

  return { iconRef, startFromClick };
}

export function SyncFooter({
  lastSynced,
  notice = null,
  isLoading,
  onRefresh,
  onSettings,
  visibleProviders,
  pinnedProvider,
  onSetSmart,
  onTogglePin,
}: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const spin = useRefreshSpin(isLoading);
  const handleRefresh = () => {
    if (isLoading) return;
    spin.startFromClick();
    onRefresh();
  };

  return (
    <footer class="sync-footer">
      <span class="sync-footer__text" role="status" aria-live="polite">
        {notice ?? formatSyncText(lastSynced, now)}
      </span>

      <div class="sync-footer__actions">
        <button
          type="button"
          class="sync-footer__icon-button"
          // Ignores clicks mid-refresh instead of `disabled`, which would dim
          // the arrow and hide its spin.
          onClick={handleRefresh}
          aria-disabled={isLoading}
          aria-label="Refresh"
          title="Refresh"
        >
          <span
            class="sync-footer__refresh-icon"
            ref={spin.iconRef}
            style={{ transformOrigin: REFRESH_SPIN_ORIGIN }}
          >
            <IconRefresh />
          </span>
        </button>

        <span class="sync-footer__divider" aria-hidden="true" />

        <DisplayModeMenu
          visibleProviders={visibleProviders}
          pinnedProvider={pinnedProvider}
          onSetSmart={onSetSmart}
          onTogglePin={onTogglePin}
        />

        <span class="sync-footer__divider" aria-hidden="true" />

        <button
          type="button"
          class="sync-footer__icon-button"
          onClick={onSettings}
          aria-label="Settings"
          title="Settings"
        >
          <IconGear />
        </button>
      </div>
    </footer>
  );
}
