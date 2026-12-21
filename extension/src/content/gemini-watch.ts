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
import { isPageReadRequest, PAGE_READ_TIMEOUT_MS, type PageReadDone } from '../page-readers';

// Must match the TAG constant in gemini-main.ts exactly.
const TAG = '__tokenomics_gemini_msg__';

// gemini-main.ts makes its usage request only after this says the user agreed.
relayConsentToMainWorld(TAG);

// The latest snapshot relay, so a "read now" answer can wait for it to land.
let lastRelay: Promise<void> = Promise.resolve();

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
  lastRelay = relaySnapshot(data.snapshot).catch(() => undefined);
});

async function relaySnapshot(snapshot: ProviderUsageSnapshot): Promise<void> {
  // Nothing leaves the page until the user agrees on the consent screen.
  if (!(await hasConsent())) return;

  const message: ExtensionMessage = { kind: 'GEMINI_USAGE', snapshot };
  await browser.runtime.sendMessage(message).catch(() => {
    // SW may be asleep — the next 5-min timer tick in gemini-main.ts will retry.
  });
}

// Refresh in the popup: read now instead of waiting for the page's timer,
// which the browser throttles in background tabs. Answers once the reading
// has reached the background, so the popup's spinner covers it.
browser.runtime.onMessage.addListener((message: unknown) => {
  if (!isPageReadRequest(message)) return undefined;
  return (async (): Promise<PageReadDone> => {
    if (await readThroughMainWorld(window, TAG, hasConsent, PAGE_READ_TIMEOUT_MS)) await lastRelay;
    return { kind: 'PAGE_READ_DONE' };
  })();
});
