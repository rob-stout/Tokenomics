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
import { claimPageReaderGuard, mayStartPageReader, newCopyId, pageReadListener } from '../page-readers';

// Build define (build.mjs): true only in self-test builds.
declare const __DIAGNOSTICS__: boolean;

// Must match the TAG constant in gemini-main.ts exactly.
const TAG = '__tokenomics_gemini_msg__';

// One live relay per page (per world): the background re-attaches this
// script to a tab that stopped answering (reattach.ts). The guard holds this
// copy's liveness check, so a copy cut off by an update doesn't block its
// replacement, and a live one isn't doubled.
const GUARD_KEY = '__tokenomics_gemini_relay_active__';
const w = window as unknown as Record<string, unknown>;
const alive = (): boolean => {
  try {
    return Boolean(browser.runtime?.id);
  } catch {
    return false;
  }
};

if (mayStartPageReader(window, 'gemini.google.com') && claimPageReaderGuard(w, GUARD_KEY, alive)) {
  // gemini-main.ts makes its usage request only after this says the user
  // agreed. A fresh relay also tells an older MAIN copy still in the page
  // the current consent, so a STOP the cut-off relay could not pass reaches it.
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

  if (__DIAGNOSTICS__) {
    const started: ExtensionMessage = { kind: 'PAGE_READER_STARTED', site: 'gemini', copy: newCopyId() };
    void browser.runtime.sendMessage(started).catch(() => undefined);
  }
}
