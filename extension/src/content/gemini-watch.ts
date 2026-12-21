/**
 * ISOLATED-world relay for Gemini consumer usage.
 *
 * gemini-main.ts runs in MAIN world (declared via `"world": "MAIN"` in the
 * manifest) and posts results as window.postMessage. This script — running in
 * the default ISOLATED world — listens for those messages and forwards them to
 * the service worker via browser.runtime.sendMessage, which MAIN world cannot
 * call directly.
 *
 * The previous approach (el.textContent = code inline-script injection) threw
 * a Trusted Types violation on gemini.google.com:
 *   "This document requires 'TrustedScript' assignment."
 * Using `"world": "MAIN"` in the manifest is the correct MV3 replacement.
 */

import browser from 'webextension-polyfill';
import type { ExtensionMessage } from '../messages';
import { hasConsent } from '../storage';
import type { ProviderUsageSnapshot } from '../snapshot';
import { relayConsentToMainWorld } from './consent-relay';
import { readThroughMainWorld } from './main-world-read';
import {
  isTopFrame,
  PAGE_READ_TIMEOUT_MS,
  pageReadListener,
  relayToBackground,
  type RelayReport,
} from '../page-readers';

// Must match the TAG constant in gemini-main.ts exactly.
const TAG = '__tokenomics_gemini_msg__';

// One live relay per page: the background re-attaches this script to tabs
// that were open before an install or update (reattach.ts), and a page the
// browser already injected must not get a second copy relaying everything
// twice. An orphaned copy from before an update has its own (dead) world.
const GUARD_KEY = '__tokenomics_gemini_relay_active__';
const w = window as unknown as Record<string, unknown>;
if (!w[GUARD_KEY] && isTopFrame(window)) {
  w[GUARD_KEY] = true;

  // gemini-main.ts makes its usage request only after this says the user agreed.
  relayConsentToMainWorld(TAG);

  // The latest snapshot relay, so a "read now" answer can wait for it to land.
  let lastRelay: Promise<RelayReport> = Promise.resolve({ relay: 'skipped' });

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as {
      tag?: string;
      kind?: string;
      snapshot?: ProviderUsageSnapshot;
    };
    if (data?.tag !== TAG) return;
    if (data.kind !== 'GEMINI_USAGE') return;
    if (!data.snapshot) return;
    lastRelay = relaySnapshot(data.snapshot);
  });

  /** Never rejects. A failure is kept (not thrown) so "read now" can report it. */
  async function relaySnapshot(snapshot: ProviderUsageSnapshot): Promise<RelayReport> {
    // Nothing leaves the page until the user agrees on the consent screen.
    if (!(await hasConsent().catch(() => false))) return { relay: 'skipped' };

    // A failure (e.g. the background asleep) waits for the next 5-min timer tick
    // in gemini-main.ts.
    const message: ExtensionMessage = { kind: 'GEMINI_USAGE', snapshot };
    return relayToBackground(() => browser.runtime.sendMessage(message));
  }

  // Refresh in the popup: read now instead of waiting for the page's timer,
  // which the browser throttles in background tabs. Answers once the reading
  // has reached the background, so the popup's spinner covers it, with how
  // each hop went (status words only).
  browser.runtime.onMessage.addListener(
    pageReadListener('gemini', async () => {
      const asked = await readThroughMainWorld(window, TAG, hasConsent, PAGE_READ_TIMEOUT_MS);
      // GEMINI_USAGE is posted before READ_DONE, so lastRelay is this read's.
      // `none` from an answering MAIN script: a copy from an older build (its
      // page guard keeps a newer one from starting), which may have posted.
      const posted = asked.read === 'ok' || (asked.mainWorld === 'answered' && asked.read === 'none');
      const relay: RelayReport = posted ? await lastRelay : { relay: 'skipped' };
      return { ...asked, ...relay };
    }),
  );
}
