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
import { mayReadHere } from './may-read';
import { extensionConnected, removeMessageListenerQuietly, sendOrReject, sendQuietly } from './quiet-runtime';
import { relayConsentToMainWorld } from './consent-relay';
import { createGeminiRelay } from './gemini-relay';
import { claimPageCopy, COPY_LABEL } from './page-copy';
import { mayStartPageReader, pageReadListener, type PageReaderStatus } from '../page-readers';

// Build define (build.mjs): true only in self-test builds.
declare const __DIAGNOSTICS__: boolean;

// Must match the TAG constant in gemini-main.ts exactly.
const TAG = '__tokenomics_gemini_msg__';

if (mayStartPageReader(window, 'gemini.google.com')) {
  // Declared before the copy check below, which can retire this copy at once.
  let onWindowMessage: ((event: MessageEvent) => void) | undefined;
  let onRuntimeMessage: ((message: unknown) => undefined) | undefined;
  let stopConsentRelay: (() => void) | undefined;
  let retired = false;
  /** Stops everything this copy listens to; quiet, even when its extension is gone. */
  const stop = (): void => {
    if (retired) return;
    retired = true;
    if (onWindowMessage) window.removeEventListener('message', onWindowMessage);
    if (onRuntimeMessage) removeMessageListenerQuietly(onRuntimeMessage);
    stopConsentRelay?.();
  };
  // Newest copy wins (page-copy.ts): this relay takes the page over from any
  // older one (cut off by an update, or a copy in another world), which
  // stops relaying and answering once it hears of this one.
  const copy = claimPageCopy(document, COPY_LABEL.geminiRelay);
  const status = (s: PageReaderStatus['status']) => {
    if (!__DIAGNOSTICS__) return;
    const message: ExtensionMessage = { kind: 'PAGE_READER_STATUS', site: 'gemini', copy: copy.token, status: s };
    void sendQuietly(message);
  };
  copy.onRetire(() => {
    stop();
    status('retired');
  });
  /** False once a newer copy runs the page, or (stopping quietly) once this copy's extension is gone. */
  const stillCurrent = (): boolean => {
    if (!retired && !extensionConnected()) stop();
    return !retired && copy.isCurrent();
  };

  if (!retired) {
    // gemini-main.ts makes its usage request only after this says the user
    // agreed. A fresh relay also tells an older MAIN copy still in the page
    // the current consent, so a STOP the cut-off relay could not pass reaches
    // it (a MAIN copy from released 1.1.5 has no consent gate to stop).
    stopConsentRelay = relayConsentToMainWorld(TAG);

    const relay = createGeminiRelay({
      win: window,
      tag: TAG,
      hasConsent: mayReadHere,
      sendUsage: (snapshot, shape) => {
        const message: ExtensionMessage = { kind: 'GEMINI_USAGE', snapshot, ...(shape !== undefined ? { shape } : {}) };
        return sendOrReject(message);
      },
    });
    onWindowMessage = (event: MessageEvent) => {
      // Only our tag's messages are worth a copy check.
      if ((event.data as { tag?: unknown } | null)?.tag === TAG && stillCurrent()) relay.onWindowMessage(event);
    };
    window.addEventListener('message', onWindowMessage);

    // Refresh in the popup: read now instead of waiting for the page's timer,
    // which the browser throttles in background tabs. The answer (how each
    // hop went, status words only) goes back as its own PAGE_READ_DONE
    // message once the reading has reached the background. A retired copy
    // stays quiet, and only the current copy answers a liveness ping.
    onRuntimeMessage = pageReadListener(
      'gemini',
      async () => (stillCurrent() ? relay.readNow() : null),
      (answer) => {
        const message: ExtensionMessage = answer;
        return sendOrReject(message);
      },
      stillCurrent,
    );
    browser.runtime.onMessage.addListener(onRuntimeMessage);

    status(copy.tookOver ? 'took over' : 'started');
  }
}
