/**
 * Sends self-test lines to the Safari app's native handler, which writes them
 * to the Mac's unified log (subsystem com.robstout.tokenomics.safari.extension,
 * category "selftest"; Debug builds of the app only). That lets a developer
 * read a run with `log show` without anyone copying the report. Only bundled
 * into `--diagnostics` builds.
 *
 * Fire-and-forget: a send never throws and gives up after a short limit, so
 * a missing handler (Chrome, or a Release app that answers with an error) or
 * a slow one can't hold up or fail the self-test. Lines are secret-free by
 * design (see checks.ts); they are capped here as well.
 */

import { BRIDGE_HOST_NAME } from '../bridge-types';
import { SAFARI_BUILD } from '../site-access';
import { withTimeout } from '../timeout';

export const NATIVE_LINE_MAX = 500;
export const NATIVE_SEND_TIMEOUT_MS = 2_000;

export interface NativeLineMessage {
  kind: 'diagnostics';
  runId: string;
  seq: number;
  line: string;
}

export interface NativeDoneMessage {
  kind: 'diagnostics';
  runId: string;
  done: true;
  total: number;
  /** Seq numbers that still failed after a retry (absent when every line went out). */
  missing?: number[];
}

export type NativeDiagnosticsMessage = NativeLineMessage | NativeDoneMessage;

/** Sends one message; resolves when answered, rejects on error. Injected for tests. */
export type NativeSend = (message: NativeDiagnosticsMessage) => Promise<unknown>;

export function capLine(line: string): string {
  const oneLine = line.replace(/\s+/g, ' ').trim();
  return oneLine.length > NATIVE_LINE_MAX ? `${oneLine.slice(0, NATIVE_LINE_MAX - 1)}…` : oneLine;
}

/**
 * `page-…` for a run started on the self-test page, `auto-…` for the
 * background's own, `boot-…` for the background's start-up and crash lines.
 */
export function newRunId(kind: 'page' | 'auto' | 'boot', now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${kind}-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

export interface NativeLog {
  readonly runId: string;
  /** Never rejects. Callers may ignore it, or await it before a step that can freeze. */
  line(text: string): Promise<void>;
  /** Sends the closing message with the number of lines sent. Never rejects. */
  done(): Promise<void>;
}

/**
 * Lines go out one at a time, in order: Safari dropped lines when many native
 * messages were in flight at once (seq 45–66 of a 76-line run went missing,
 * 2026-12-06). It still lost the odd single line, so a send that fails or
 * times out is tried once more, and `done` lists the seq numbers that never
 * went out. Each try gives up after `timeoutMs`, so a stuck handler delays
 * the queue by at most twice that per line and never stops it.
 */
export function nativeLog(runId: string, send: NativeSend, timeoutMs = NATIVE_SEND_TIMEOUT_MS): NativeLog {
  let seq = 0;
  const missing: number[] = [];
  let queue: Promise<void> = Promise.resolve();
  const attempt = (message: NativeDiagnosticsMessage) =>
    withTimeout('self-test native log', timeoutMs, () => send(message)).then(
      () => true,
      () => false,
    );
  const deliver = async (message: NativeDiagnosticsMessage): Promise<boolean> =>
    (await attempt(message)) || (await attempt(message));
  const enqueue = (task: () => Promise<void>): Promise<void> => {
    queue = queue.then(task);
    return queue;
  };
  return {
    runId,
    line(text) {
      seq += 1;
      const message: NativeLineMessage = { kind: 'diagnostics', runId, seq, line: capLine(text) };
      return enqueue(async () => {
        if (!(await deliver(message))) missing.push(message.seq);
      });
    },
    done() {
      // Built when its turn comes, so it knows how every line before it went.
      return enqueue(async () => {
        const message: NativeDoneMessage = { kind: 'diagnostics', runId, done: true, total: seq };
        if (missing.length > 0) message.missing = [...missing];
        await deliver(message);
      });
    },
  };
}

/**
 * The real channel: the same `runtime.sendNativeMessage` the bridge uses.
 * Safari routes it to the app extension's handler (the host name is ignored);
 * WebKit offers it to extension pages and the background alike. Safari only:
 * on Chrome it would start the stdio bridge host just to be refused.
 */
export const sendToNativeHandler: NativeSend = (message) =>
  new Promise((resolve, reject) => {
    if (!SAFARI_BUILD) {
      reject(new Error('self-test lines go to the native log on Safari only'));
      return;
    }
    const runtime = (globalThis as { chrome?: { runtime?: { sendNativeMessage?: unknown; lastError?: { message?: string } } } })
      .chrome?.runtime;
    if (!runtime || typeof runtime.sendNativeMessage !== 'function') {
      reject(new Error('native messaging not available'));
      return;
    }
    const sendNativeMessage = runtime.sendNativeMessage as (host: string, msg: unknown, cb: (raw: unknown) => void) => void;
    sendNativeMessage.call(runtime, BRIDGE_HOST_NAME, message, (raw) => {
      if (runtime.lastError) reject(new Error(runtime.lastError.message ?? 'native message failed'));
      else resolve(raw);
    });
  });

