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
import { mayReadHere } from './may-read';
import { relayConsentToMainWorld } from './consent-relay';
import { watchSiteOpened } from './site-opened';

// Set by build.mjs; used directly so Chrome and Edge bundles drop the Safari part.
declare const __SAFARI_BUILD__: boolean;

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
  if (!(await mayReadHere())) return;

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
 * Safari only: ask the background to read now that an app.leonardo.ai tab is
 * here. The background reads the session through this tab (site-transport.ts)
 * now; this script no longer fetches it itself.
 */
if (__SAFARI_BUILD__) {
  watchSiteOpened(() => {
    void (async () => {
      if (!(await mayReadHere())) return;
      await browser.runtime.sendMessage({ kind: 'SITE_OPENED', provider: 'leonardo' }).catch(() => {
        // Background restarting — the next visit or alarm catches up.
      });
    })();
  });
}
