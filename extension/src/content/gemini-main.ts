import { watchActivity } from './after-activity';
import { createConsentGate, gateSignal } from './consent-gate';
import { readNowId } from './main-world-read';
import { claimPageCopy, COPY_LABEL } from './page-copy';
import { TimeoutError, withTimeout } from '../timeout';
import type { PageReadResult } from '../page-readers';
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
 *   3. Parse the response via extractRpc + mapToSnapshot (duplicated from
 *      gemini.ts — this script is a standalone IIFE; it cannot import modules).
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

  // ── batchexecute helpers ────────────────────────────────────────────────────
  // Duplicated from src/gemini.ts — DO NOT import from there; this is a
  // MAIN-world IIFE with no module system available at runtime.

  /**
   * Strip the batchexecute envelope; return the decoded inner payload for
   * rpcid. `undefined` when the response has no entry for rpcid at all, null
   * when it has one whose payload doesn't decode.
   */
  function extractRpc(text: string, rpcid: string): unknown | null | undefined {
    for (const line of text.split('\n')) {
      if (!line.startsWith('[["wrb.fr"')) continue;
      let outer: unknown;
      try {
        outer = JSON.parse(line);
      } catch {
        continue;
      }
      if (!Array.isArray(outer)) continue;
      for (const entry of outer as unknown[]) {
        if (
          Array.isArray(entry) &&
          (entry as unknown[])[0] === 'wrb.fr' &&
          (entry as unknown[])[1] === rpcid &&
          typeof (entry as unknown[])[2] === 'string'
        ) {
          try {
            return JSON.parse((entry as unknown[])[2] as string);
          } catch {
            return null;
          }
        }
      }
    }
    return undefined;
  }

  /** Safely coerce an unknown value to a finite number; returns 0 otherwise. */
  function num(v: unknown): number {
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  }

  /**
   * Utilization 0-1. Newer payloads carry the window's cap at index 6, which
   * makes (cap - remaining) / cap exact; older ones only have the index1
   * fraction, so fall back to that.
   */
  function utilizationFraction(win: unknown): number {
    const w = win as unknown[] | null;
    const remaining = w?.[0];
    const cap = w?.[6];
    if (
      typeof cap === 'number' && Number.isFinite(cap) && cap > 0 &&
      typeof remaining === 'number' && Number.isFinite(remaining)
    ) {
      return (cap - remaining) / cap;
    }
    return num(w?.[1]);
  }

  const FIVE_HOUR_SEC = 5 * 3600;
  const WEEK_SEC = 7 * 86400;
  const PERIOD_LABEL: Record<number, string> = { 1: '5-Hour Window', 2: 'Weekly' };

  /**
   * Map the decoded jSf9Qc payload to a ProviderUsageSnapshot shape.
   *
   * index0 = remaining compute units (unused here — counts down with use).
   * index1 = utilization fraction 0–1 (used / cap) → utilization% = index1 * 100.
   * Confirmed via a before/after capture 2026-06-02: a task that burned 227 units
   * took index0 600→373 and index1 0→0.38 = 227/600.
   */
  function mapToSnapshot(inner: unknown, now: number): unknown {
    const windows: unknown[] =
      Array.isArray((inner as unknown[] | null)?.[1])
        ? (inner as unknown[])[1] as unknown[]
        : [];

    let shortWindow: unknown | null = null;
    let longWindow: unknown | null = null;

    for (const win of windows) {
      const utilFraction = utilizationFraction(win);
      const periodType = num((win as unknown[])?.[2]);
      const resetSec = num(((win as unknown[])?.[3] as unknown[][])?.[0]?.[0]);

      const entry = {
        label: PERIOD_LABEL[periodType] ?? `Window ${periodType}`,
        utilization: Math.min(100, Math.max(0, Math.round(utilFraction * 100))),
        resetsAt: resetSec > 0 ? new Date(resetSec * 1000).toISOString() : '',
        windowDurationSec: periodType === 2 ? WEEK_SEC : FIVE_HOUR_SEC,
      };

      if (periodType === 2) {
        longWindow = entry;
      } else {
        shortWindow = entry;
      }
    }

    return {
      provider: 'geminiConsumer',
      shortWindow: shortWindow ?? {
        label: '5-Hour Window',
        utilization: 0,
        resetsAt: '',
        windowDurationSec: FIVE_HOUR_SEC,
      },
      longWindow,
      extras: {},
      planLabel: 'Gemini',
      capturedAt: now,
      estimated: false,
    };
  }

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
      const wiz = (window as unknown as Record<string, unknown>).WIZ_global_data as
        | Record<string, string>
        | undefined ?? {};

      // If session tokens are absent the user is likely logged out — skip
      // silently rather than firing a 400 at the batchexecute endpoint.
      if (!wiz.SNlM0e && !wiz.FdrFJe) return 'no-tokens';

      const params = new URLSearchParams({
        rpcids: 'jSf9Qc',
        'source-path': '/usage',
        bl: wiz.cfb2h ?? '',
        'f.sid': wiz.FdrFJe ?? '',
        hl: 'en',
        _reqid: String(Math.floor(Math.random() * 1e6)),
        rt: 'c',
      });

      const body = new URLSearchParams();
      body.set('f.req', JSON.stringify([[['jSf9Qc', '[]', null, 'generic']]]));
      if (wiz.SNlM0e) body.set('at', wiz.SNlM0e);

      let text: string;
      try {
        const got = await withTimeout('gemini usage', REQUEST_TIMEOUT_MS, async (signal) => {
          const res = await fetch('/_/BardChatUi/data/batchexecute?' + params.toString(), {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body: body.toString(),
            signal,
          });
          return res.ok ? { text: await res.text() } : { status: res.status };
        });
        if ('status' in got) return `http-${got.status}`;
        text = got.text;
      } catch (err) {
        return err instanceof TimeoutError ? 'timeout' : 'network-error';
      }
      const inner = extractRpc(text, 'jSf9Qc');
      if (inner === undefined) return 'no-rpc-entry';
      if (!inner) return 'parse-empty';

      const snapshot = mapToSnapshot(inner, Date.now());
      window.postMessage({ tag: TAG, kind: 'GEMINI_USAGE', snapshot }, '*');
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
    stopWatching = watchActivity(/StreamGenerate/, () => void fetchAndPost());
    timerId = window.setInterval(() => void fetchAndPost(), POLL_INTERVAL_MS);

    // Stop for good only when the page is really going away. A page put in the
    // back/forward cache (persisted) keeps its timer, which resumes on return.
    window.addEventListener('pagehide', (event: PageTransitionEvent) => {
      if (!event.persisted) window.clearInterval(timerId);
    });
  }
}
