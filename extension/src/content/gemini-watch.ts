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
import { relayConsentToMainWorld } from './consent-relay';
import { createGeminiRelay } from './gemini-relay';
import { isTopFrame, pageReadListener } from '../page-readers';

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

  const relay = createGeminiRelay({
    win: window,
    tag: TAG,
    hasConsent,
    sendUsage: (snapshot) => {
      const message: ExtensionMessage = { kind: 'GEMINI_USAGE', snapshot };
      return browser.runtime.sendMessage(message);
    },
  });
  window.addEventListener('message', (event: MessageEvent) => relay.onWindowMessage(event));

  // Refresh in the popup: read now instead of waiting for the page's timer,
  // which the browser throttles in background tabs. The answer (how each hop
  // went, status words only) goes back as its own PAGE_READ_DONE message
  // once the reading has reached the background.
  browser.runtime.onMessage.addListener(
    pageReadListener('gemini', relay.readNow, (done) => {
      const message: ExtensionMessage = done;
      return browser.runtime.sendMessage(message);
    }),
  );
}
