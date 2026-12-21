/**
 * Whether a content script may read here: consent given, and not a private
 * window. `extension.inIncognitoContext` is true in a content script running
 * in a private window (Chrome and Edge, once the user allows the extension
 * there; Safari, once allowed in Private Browsing), so a private tab never
 * starts a read, captures a token or reports activity. The background drops
 * anything from a private tab anyway (private-windows.ts).
 */

import browser from 'webextension-polyfill';
import { hasConsent } from '../storage';

export function inPrivateWindow(): boolean {
  const extension = (browser as { extension?: { inIncognitoContext?: boolean } }).extension;
  return extension?.inIncognitoContext === true;
}

export async function mayReadHere(): Promise<boolean> {
  if (inPrivateWindow()) return false;
  return hasConsent();
}
