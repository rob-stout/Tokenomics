import type { BridgeState } from '../../bridge';
import { TRYTOKENOMICS_URL } from '../../urls';
import { bridgeBannerKind } from '../popup-logic';

interface Props {
  bridgeState: BridgeState | null;
}

/**
 * Slim banner at the top of the popup that signals Mac app connection status.
 *
 * - No bridge data yet or stale (>5min): a neutral note pointing to the Mac
 *   app. Not a warning — the extension works on its own. Shown only once
 *   storage has been loaded (bridgeState !== null).
 * - The Mac app answered but refused the sync: a caution saying so.
 * - The host answered but the menu-bar app isn't running: a caution saying so.
 * - Recent success: "Mac app connected" in a subtle footer chip.
 * - Recent success but with error entries: small warning indicator instead.
 */
export function BridgeBanner({ bridgeState }: Props) {
  const kind = bridgeBannerKind(bridgeState, Date.now());
  if (kind === null) return null;

  if (kind === 'note') {
    return (
      <div class="bridge-banner bridge-banner--note" role="status" aria-live="polite">
        <span class="bridge-banner__text">
          Works on its own.{' '}
          <a
            class="bridge-banner__link"
            href={TRYTOKENOMICS_URL}
            target="_blank"
            rel="noreferrer noopener"
          >
            Get the Mac app
          </a>{' '}
          for menu bar rings.
        </span>
      </div>
    );
  }

  if (kind === 'hostError') {
    return (
      <div class="bridge-banner bridge-banner--caution" role="status">
        <span class="bridge-banner__text">
          Can’t sync with the Mac app. Updating Tokenomics on your Mac may fix it.
        </span>
      </div>
    );
  }

  if (kind === 'macNotRunning') {
    return (
      <div class="bridge-banner bridge-banner--caution" role="status">
        <span class="bridge-banner__text">Mac app isn’t running. Open Tokenomics on your Mac to sync.</span>
      </div>
    );
  }

  if (kind === 'unstable') {
    return (
      <div class="bridge-banner bridge-banner--caution" role="status">
        <span class="bridge-banner__text">Mac app connection unstable</span>
      </div>
    );
  }

  // Happy path — subtle connected chip (uses footer slot visually).
  return (
    <div class="bridge-banner bridge-banner--ok" role="status" aria-label="Mac app connected">
      <span class="bridge-banner__connected-dot" aria-hidden="true" />
      <span class="bridge-banner__text">
        Mac app connected
      </span>
    </div>
  );
}
