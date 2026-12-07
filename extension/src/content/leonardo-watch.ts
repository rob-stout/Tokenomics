/**
 * ISOLATED-world relay for Leonardo.ai Auth0 token capture.
 *
 * leonardo-main.ts runs in MAIN world (declared via `"world": "MAIN"` in the
 * manifest) and intercepts the page's own GraphQL fetch calls to capture the
 * Auth0 access token. It posts results via window.postMessage. This script —
 * running in the default ISOLATED world — listens for those messages and
 * forwards them to the service worker via browser.runtime.sendMessage, which
 * MAIN world cannot call directly.
 *
 * The TAG constant must match the LEO_TAG constant in leonardo-main.ts exactly.
 */

import browser from 'webextension-polyfill';
import type { ExtensionMessage } from '../messages';
import { hasConsent } from '../storage';
import { relayConsentToMainWorld } from './consent-relay';
import { fetchLeonardoSessionCredentials } from '../leonardo';
import { SAFARI_BUILD } from '../site-access';
import { listenForTabProbes } from '../diagnostics/tab-probe-listener';

// Self-test builds only (build.mjs): lets the background ask this tab to make
// the site's sign-in request, to measure in-tab reading. Dropped elsewhere.
declare const __DIAGNOSTICS__: boolean;
if (__DIAGNOSTICS__) listenForTabProbes(browser.runtime);

// Must match LEO_TAG in leonardo-main.ts exactly.
const LEO_TAG = '__tokenomics_leonardo_msg__';

// leonardo-main.ts posts captured credentials only after this says the user agreed.
relayConsentToMainWorld(LEO_TAG);

window.addEventListener('message', async (event: MessageEvent) => {
  if (event.source !== window) return;
  const data = event.data as {
    tag?: string;
    kind?: string;
    idToken?: string;
    userSub?: string;
  };
  if (data?.tag !== LEO_TAG) return;
  if (data.kind !== 'LEONARDO_TOKEN') return;
  if (!data.idToken || !data.userSub) return;

  // Nothing leaves the page until the user agrees on the consent screen.
  if (!(await hasConsent())) return;

  const message: ExtensionMessage = {
    kind: 'LEONARDO_TOKEN',
    idToken: data.idToken,
    userSub: data.userSub,
  };
  browser.runtime.sendMessage(message).catch(() => {
    // SW may be asleep — the next page request will re-trigger the hook.
  });
});

/**
 * Safari only: hand the service worker Leonardo's session token from this page.
 *
 * In Safari the service worker's own call to /api/auth/get-session comes back
 * signed out: Safari doesn't attach leonardo.ai's sign-in cookie to requests
 * from the extension (seen live 2026-12-06). From this page the same call is a
 * same-site request with the cookie, so it returns the session. The worker
 * keeps the token in memory (storage.session) and reads the balance with it,
 * as it does with a token the MAIN-world hook captured. Opening the site also
 * gives a first reading now instead of at the next 10-minute check.
 */
async function sendSessionToken(): Promise<void> {
  if (!(await hasConsent())) return;
  const creds = await fetchLeonardoSessionCredentials();
  if (!creds) return;
  const message: ExtensionMessage = { kind: 'LEONARDO_TOKEN', idToken: creds.idToken, userSub: creds.userSub };
  await browser.runtime.sendMessage(message).catch(() => {
    // Service worker restarting: the next visit sends it again.
  });
}

if (SAFARI_BUILD) void sendSessionToken();
