import { watchActivity } from './after-activity';
import { createConsentGate, gateSignal } from './consent-gate';
import { readNowId } from './main-world-read';
import { claimPageCopy, COPY_LABEL } from './page-copy';
import { fetchGeminiUsageInPage, MAX_GEMINI_RESPONSE_CHARS } from './gemini-usage-fetch';
import type { PageReadResult } from '../page-readers';
// The parsing is gemini.ts's own (bundled into this script by esbuild), so
// the page, the one-shot read and the tests all map windows the same way.
import { extractRpc, mapToSnapshot, parseWindows, unknownWindowFacts } from '../gemini';

// Build define (build.mjs): true only in self-test builds.
declare const __DIAGNOSTICS__: boolean;
/**
 * MAIN-world content script for Gemini consumer usage.
 *
 * Declared in manifest.json with `"world": "MAIN"` so it runs directly in the
 * page's JavaScript context — no inline <script> injection, no Trusted Types
 * violation. gemini.google.com enforces `require-trusted-types-for 'script'`,
 * which blocks the previous `el.textContent = code` approach.
 *
 * This script MUST NOT use any chrome.* / browser.* APIs — those are only
 * available in the ISOLATED world. Results are posted back to gemini-watch.ts
 * (the ISOLATED relay) via window.postMessage.
 *
 * Flow:
 *   0. Wait for GO from gemini-watch.ts (consent-gate.ts): no request is made
 *      before the user has agreed, or after they choose "Stop reading".
 *   1. Then poll briefly for WIZ_global_data (the page sets
 *      session tokens after DOMContentLoaded — typically within a few seconds).
 *   2. Once tokens appear, replay the jSf9Qc batchexecute RPC from the page's
 *      own session credentials (XSRF + f.sid + bl). These tokens expire with the
 *      session and are not available in the service worker.
 *   3. Parse the response with gemini.ts extractRpc + mapToSnapshot (bundled
 *      in; the same code the background uses for a one-shot read).
 *   4. Post { tag, kind: 'GEMINI_USAGE', snapshot } via window.postMessage('*').
 *   5. Re-poll every 5 min while the tab is alive; clear on pagehide.
 *   6. On READ_NOW from the relay (the popup's Refresh), read once more
 *      (still gated) and post READ_DONE with the same id and how the read
 *      ended (a status word only — no body, token or account data).
 */

// --- constants shared with gemini-watch.ts (must match exactly) ---
const TAG = '__tokenomics_gemini_msg__';
const POLL_INTERVAL_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;
/** Above any numbered window guard an older test build may have set. */
const LEGACY_GUARD_VERSION = 3;

// --- one running copy per page, newest wins (page-copy.ts) ---
// Top frame of gemini.google.com only: a re-attach injects by tab id, and the
// tab can have navigated elsewhere in between.
const onGemini = window.top === window && location.hostname === 'gemini.google.com';
if (onGemini) {
  // Declared before the copy check below, which can retire this copy at once
  // (an older copy that started late), so stopping never meets them unset.
  let timerId: number | undefined;
  let stopWatching: (() => void) | undefined;
  let onMessage: ((event: MessageEvent) => void) | undefined;
  // Set once a newer copy runs the page: this one goes quiet for good.
  let retired = false;
  const copy = claimPageCopy(document, COPY_LABEL.geminiMain);
  copy.onRetire(() => {
    retired = true;
    if (timerId !== undefined) window.clearInterval(timerId);
    stopWatching?.();
    if (onMessage) window.removeEventListener('message', onMessage);
  });
  // Copies from before page-copy.ts. The released 1.1.5 copy (window guard
  // `true`) can't be stopped from here: it keeps its 5-minute poll until the
  // tab reloads, and it has no consent gate. Its readings arrive alongside
  // ours; the background drops one that repeats the last within 30 s, which
  // catches readings sent together, not two copies polling out of step. A
  // numbered guard (test builds only) stops on MAIN_TAKEOVER; setting it to
  // 3 keeps such a copy, injected later, from starting.
  (window as unknown as Record<string, unknown>).__tokenomics_gemini_active__ = LEGACY_GUARD_VERSION;
  window.postMessage({ tag: TAG, kind: 'MAIN_TAKEOVER', version: LEGACY_GUARD_VERSION }, '*');
  /** False once a newer copy runs the page (asks the other copies first). */
  const stillCurrent = (): boolean => !retired && copy.isCurrent();

  // ── RPC replay ──────────────────────────────────────────────────────────────

  // Overlapping callers (the timer, a READ_NOW from each live relay) share
  // one request.
  let inFlight: Promise<PageReadResult> | null = null;
  function fetchAndPost(): Promise<PageReadResult> {
    // Checked before sharing, so a gated call can't hand its answer to a read
    // that GO has just allowed.
    if (!stillCurrent() || !gate.allowed) return Promise.resolve('gated');
    inFlight ??= readOnce().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  /**
   * Reads once and posts the usage. Returns how it ended as a status word
   * (see PageReadResult in page-readers.ts), which READ_DONE carries back for
   * the self-test build's log. Never throws and never logs to the page. The
   * request is bounded, so a hung one can't hold the shared read for ever.
   */
  async function readOnce(): Promise<PageReadResult> {
    if (!stillCurrent() || !gate.allowed) return 'gated';
    try {
      // The request itself is shared with the background's one-shot read
      // (gemini-usage-fetch.ts); no session tokens means signed out.
      const got = await fetchGeminiUsageInPage(REQUEST_TIMEOUT_MS, MAX_GEMINI_RESPONSE_CHARS);
      if (got.status !== 'ok' || !('text' in got)) return got.status;
      const text = got.text;
      const inner = extractRpc(text, 'jSf9Qc');
      // No jSf9Qc entry at all, or one whose payload doesn't decode.
      if (inner === undefined) return 'no-rpc-entry';
      if (inner === null) return 'parse-empty';

      const snapshot = mapToSnapshot(inner, Date.now());
      // Self-test builds: the windows' shape (types, reset present, entry
      // lengths; no usage numbers), to learn new payload shapes live.
      const shape = __DIAGNOSTICS__
        ? {
            windows: parseWindows(inner).map((w) => ({ periodType: w.periodType, hasReset: w.resetSec > 0, length: w.length })),
            unknown: unknownWindowFacts(inner),
          }
        : undefined;
      window.postMessage({ tag: TAG, kind: 'GEMINI_USAGE', snapshot, ...(shape ? { shape } : {}) }, '*');
      return 'ok';
    } catch {
      // Never surface errors to the page — we are a silent observer.
      return 'script-error';
    }
  }

  // ── startup poll ────────────────────────────────────────────────────────────
  // WIZ_global_data isn't populated at document_start; the page's bootstrap
  // sets it shortly after. Poll up to ~20s before giving up on the first call.

  function startWhenReady(attempt: number): void {
    const wiz = (window as unknown as Record<string, unknown>).WIZ_global_data as
      | Record<string, string>
      | undefined;
    if (wiz?.SNlM0e) {
      void fetchAndPost();
      return;
    }
    if (attempt < 40) window.setTimeout(() => startWhenReady(attempt + 1), 500);
  }

  // ── consent gate ───────────────────────────────────────────────────────────
  const gate = createConsentGate();
  onMessage = (event: MessageEvent) => {
    if (event.source !== window) return;
    // Only our tag's messages count, so the page's own traffic costs nothing.
    if ((event.data as { tag?: unknown } | null)?.tag !== TAG || !stillCurrent()) return;
    const signal = gateSignal(event.data, TAG);
    if ((signal === 'GO' || signal === 'STOP') && gate.apply(signal)) startWhenReady(0);
    // Refresh in the popup (main-world-read.ts). fetchAndPost checks the gate
    // itself; DONE is posted either way so the relay isn't left waiting.
    const readId = readNowId(event.data, TAG);
    if (readId !== null) {
      void fetchAndPost().then((read) => window.postMessage({ tag: TAG, kind: 'READ_DONE', id: readId, read }, '*'));
    }
  };
  if (!retired) {
    window.addEventListener('message', onMessage);
    window.postMessage({ tag: TAG, kind: 'READY' }, '*');

    // Refresh right after you send a prompt (StreamGenerate).
    // Prompts moved from StreamGenerate to geminiweb-pa…/v1/executeGraphqlStream
    // (seen live 2026-12-23; only fires around a send, never while idle).
    stopWatching = watchActivity(/StreamGenerate|\/v1\/executeGraphqlStream/, () => void fetchAndPost());
    timerId = window.setInterval(() => void fetchAndPost(), POLL_INTERVAL_MS);

    // Stop for good only when the page is really going away. A page put in the
    // back/forward cache (persisted) keeps its timer, which resumes on return.
    window.addEventListener('pagehide', (event: PageTransitionEvent) => {
      if (!event.persisted) window.clearInterval(timerId);
    });
  }
}
