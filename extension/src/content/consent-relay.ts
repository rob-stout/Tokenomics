/**
 * ISOLATED-world half of the consent gate (see consent-gate.ts): tells the
 * page's MAIN-world script whether it may read, now and whenever consent changes.
 */

import browser from 'webextension-polyfill';
import { CONSENT_KEY, isConsentGranted } from '../consent-state';
import { inPrivateWindow, mayReadHere } from './may-read';
import { gateSignal } from './consent-gate';

export function relayConsentToMainWorld(tag: string): void {
  const post = (kind: 'GO' | 'STOP') => window.postMessage({ tag, kind }, '*');
  const postCurrent = async () => post((await mayReadHere()) ? 'GO' : 'STOP');

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    if (gateSignal(event.data, tag) === 'READY') void postCurrent();
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(CONSENT_KEY in changes)) return;
    post(!inPrivateWindow() && isConsentGranted(changes[CONSENT_KEY]?.newValue) ? 'GO' : 'STOP');
  });

  void postCurrent();
}
