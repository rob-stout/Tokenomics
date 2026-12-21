/**
 * ISOLATED-world half of the consent gate (see consent-gate.ts): tells the
 * page's MAIN-world script whether it may read, now and whenever consent changes.
 *
 * GO is posted only once consent and the private-window check (may-read.ts)
 * have both resolved, so a MAIN-world reader never starts before them. An
 * orphaned copy (its extension updated away) can't read storage: its checks
 * come back false, and nothing it does may throw into the page.
 */

import browser from 'webextension-polyfill';
import { CONSENT_KEY, isConsentGranted } from '../consent-state';
import { mayReadHere, privateWindow } from './may-read';
import { gateSignal } from './consent-gate';

/** Returns a stop function (a relay that retires stops answering). */
export function relayConsentToMainWorld(tag: string): () => void {
  let stopped = false;
  const post = (kind: 'GO' | 'STOP') => {
    if (!stopped) window.postMessage({ tag, kind }, '*');
  };
  const postCurrent = () =>
    mayReadHere()
      .then((ok) => post(ok ? 'GO' : 'STOP'))
      .catch(() => post('STOP'));

  const onMessage = (event: MessageEvent) => {
    if (event.source !== window) return;
    if (gateSignal(event.data, tag) === 'READY') void postCurrent();
  };
  window.addEventListener('message', onMessage);

  const onChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'local' || !(CONSENT_KEY in changes)) return;
    const granted = isConsentGranted(changes[CONSENT_KEY]?.newValue);
    if (!granted) {
      post('STOP');
      return;
    }
    void privateWindow()
      .then((isPrivate) => post(isPrivate ? 'STOP' : 'GO'))
      .catch(() => post('STOP'));
  };
  try {
    browser.storage.onChanged.addListener(onChanged);
  } catch {
    // Orphaned already: nothing to listen to.
  }

  void postCurrent();

  return () => {
    stopped = true;
    window.removeEventListener('message', onMessage);
    try {
      browser.storage.onChanged.removeListener(onChanged);
    } catch {
      // The extension is gone: nothing to remove.
    }
  };
}
