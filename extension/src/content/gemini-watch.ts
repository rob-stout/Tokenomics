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
import { claimPageCopy } from './page-copy';
import { mayStartPageReader, pageReadListener, type PageReaderStatus } from '../page-readers';

// Build define (build.mjs): true only in self-test builds.
declare const __DIAGNOSTICS__: boolean;

// Must match the TAG constant in gemini-main.ts exactly.
const TAG = '__tokenomics_gemini_msg__';

if (mayStartPageReader(window, 'gemini.google.com')) {
  // Newest copy wins (page-copy.ts): this relay takes the page over from any
  // older one (cut off by an update, or a duplicate in another world), which
  // stops relaying and answering once it sees the newer claim.
  const copy = claimPageCopy(document, 'data-tokenomics-gemini-relay');
  const status = (s: PageReaderStatus['status']) => {
    if (!__DIAGNOSTICS__) return;
    const message: ExtensionMessage = { kind: 'PAGE_READER_STATUS', site: 'gemini', copy: copy.token, status: s };
    void browser.runtime.sendMessage(message).catch(() => undefined);
  };
  let retired = false;
  const stillCurrent = (): boolean => {
    if (!retired && !copy.isCurrent()) {
      retired = true;
      status('retired');
    }
    return !retired;
  };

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
  window.addEventListener('message', (event: MessageEvent) => {
    if (stillCurrent()) relay.onWindowMessage(event);
  });

  // Refresh in the popup: read now instead of waiting for the page's timer,
  // which the browser throttles in background tabs. The answer (how each hop
  // went, status words only) goes back as its own PAGE_READ_DONE message
  // once the reading has reached the background. A retired copy stays quiet.
  const answer = pageReadListener(
    'gemini',
    async () => (stillCurrent() ? relay.readNow() : null),
    (done) => {
      const message: ExtensionMessage = done;
      return browser.runtime.sendMessage(message);
    },
  );
  browser.runtime.onMessage.addListener(answer);

  status(copy.tookOver ? 'took over' : 'started');
}
