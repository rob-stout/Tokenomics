/**
 * Extension calls a content script makes that can never throw into the page.
 *
 * After an extension update or reload, the copy already in an open tab is
 * cut off ("orphaned"): its `browser.runtime.*` / `browser.storage.*` calls
 * throw or reject with "Extension context invalidated", synchronously in
 * some browsers. Left uncaught, that shows up as an error in the site's own
 * console. Every content-script call goes through these instead.
 */

import browser from 'webextension-polyfill';
import type { ExtensionMessage } from '../messages';

/** Sends and forgets: never throws, never rejects. */
export function sendQuietly(message: ExtensionMessage): Promise<unknown> {
  try {
    return browser.runtime.sendMessage(message).catch(() => undefined);
  } catch {
    return Promise.resolve(undefined);
  }
}

/** Sends for callers that want the failure: a synchronous throw becomes a rejection. */
export function sendOrReject(message: ExtensionMessage): Promise<unknown> {
  try {
    return browser.runtime.sendMessage(message);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function removeMessageListenerQuietly(listener: (message: unknown) => unknown): void {
  try {
    browser.runtime.onMessage.removeListener(listener);
  } catch {
    // The extension is gone: nothing to remove.
  }
}

/**
 * False once this copy's extension context is gone (Chrome and Edge clear
 * `runtime.id` then). Safari can keep reporting an id for a cut-off copy, so
 * a true here proves nothing; a false lets a copy retire quietly.
 */
export function extensionConnected(): boolean {
  try {
    return Boolean(browser.runtime?.id);
  } catch {
    return false;
  }
}
