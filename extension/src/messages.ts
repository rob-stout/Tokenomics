/**
 * Message protocol between the popup / content scripts and the
 * background service worker.
 */

import type { ChatGPTPlan } from './chatgpt';
import type { ProviderUsageSnapshot } from './snapshot';
import type { SunoBilling } from './suno';
import type { KeyStoreFailure } from './secrets';
import type { CheckResult } from './diagnostics/report';
import type { PageReadDone, PageReaderPong, PageReaderStatus } from './page-readers';

export type ExtensionMessage =
  | { kind: 'REFRESH_REQUESTED' }
  /** The user reordered tabs in the popup; the order is already in storage. */
  | { kind: 'ORDER_CHANGED' }
  /** Popup opened: sync with the Mac now instead of waiting for the next heartbeat. */
  | { kind: 'SYNC_NOW' }
  | { kind: 'CONSENT_GRANTED' }
  /** "Stop reading and delete my data": tell the Mac to forget, before storage is cleared. */
  | { kind: 'REVOKE_CONSENT' }
  | { kind: 'CHATGPT_MESSAGE'; model: string | null; ts: number }
  | { kind: 'CHATGPT_SET_PLAN'; plan: Exclude<ChatGPTPlan, 'unknown'> | 'auto' }
  /** `shape`: self-test builds only, the windows' types/reset/lengths (gemini.ts describeWindowShape). */
  | { kind: 'GEMINI_USAGE'; snapshot: ProviderUsageSnapshot; shape?: unknown }
  /** Firebase ID token grabbed from IndexedDB on elevenlabs.io by the content script. */
  | { kind: 'ELEVENLABS_TOKEN'; token: string }
  /** A content script saw you send or generate something on this site: refresh it now. */
  | { kind: 'SITE_ACTIVITY'; provider: string }
  /** Safari: a cookie site's tab loaded or came back into view, so it can be read through now. */
  | { kind: 'SITE_OPENED'; provider: string }
  /** Cognito ID token + userSub grabbed from localStorage on app.leonardo.ai. */
  | { kind: 'LEONARDO_TOKEN'; idToken: string; userSub: string }
  /** Options page: verify a pasted API key, then store it. */
  | { kind: 'API_KEY_SAVE'; provider: 'elevenlabs' | 'leonardo'; key: string }
  /** Options page: is a usable (decryptable) API key saved? */
  | { kind: 'API_KEY_STATUS'; provider: 'elevenlabs' | 'leonardo' }
  /** Options page: delete the stored API key (capture fallback resumes). */
  | { kind: 'API_KEY_REMOVE'; provider: 'elevenlabs' | 'leonardo' }
  /** Whitelisted billing numbers fetched inside the suno.com page (no token). */
  | { kind: 'SUNO_BILLING'; billing: SunoBilling }
  /** A page reader's answer to PAGE_READ_NOW (status words only; see page-readers.ts). */
  | PageReadDone
  /** A content script that can't tell whether its tab is private asks (content/may-read.ts). */
  | { kind: 'TAB_PRIVACY_ASK' }
  /** A page reader's live copy answering a liveness ping (page-readers.ts). */
  | PageReaderPong
  /** `--diagnostics` builds only: a page-reader copy started, took over or retired (page-copy.ts). */
  | PageReaderStatus
  /** Self-test page (`--diagnostics` builds only): run the checks in the background. */
  | { kind: 'DIAGNOSTICS_RUN'; phase: 'main' | 'keystore'; runId: string };

export type ExtensionResponse =
  /** `failed`: providers whose read failed (error, unexpected answer, rate limit). */
  | { kind: 'REFRESH_COMPLETE'; failed?: string[] }
  | { kind: 'REFRESH_FAILED'; error: string }
  | { kind: 'REFRESH_BACKOFF'; until: number }
  | { kind: 'API_KEY_RESULT'; ok: true }
  | { kind: 'API_KEY_RESULT'; ok: false; error: string }
  /** `canStoreNow`: only probed while a 'safari-update' notice is up (false otherwise). */
  | { kind: 'API_KEY_STATUS'; saved: boolean; removed: KeyStoreFailure | null; canStoreNow: boolean }
  | { kind: 'DIAGNOSTICS_RESULT'; results: CheckResult[] }
  /** Answer to TAB_PRIVACY_ASK (content/may-read.ts). */
  | { kind: 'TAB_PRIVACY'; private: boolean }
  | { kind: 'ACK' };
