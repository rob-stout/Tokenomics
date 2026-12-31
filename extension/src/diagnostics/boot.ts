/**
 * The background's first words in a `--diagnostics` build: one `boot` line
 * sent to the Mac's unified log before anything else in the background runs,
 * plus a line for any uncaught error or unhandled rejection afterwards. So a
 * background that starts but whose self-test never prints can still be told
 * from one that never started. Imported first by background.ts; esbuild drops
 * it from every other build.
 *
 * Lines carry only the build stamp and an error's name and first message
 * line (capped), never a stack.
 */

import { nativeLog, newRunId, sendToNativeHandler, type NativeLog } from './native-log';
import { describeError } from './report';

// Build defines (build.mjs; build-tests.mjs sets them for node tests). Used
// directly, not through typeof, so esbuild drops this code from other builds.
declare const __DIAGNOSTICS__: boolean;
declare const __BUILD_STAMP__: string;

let bootLog: NativeLog | null = null;

/** Sends one line under this background start's `boot-…` run id. Never throws. */
export function bootLine(text: string): void {
  if (!__DIAGNOSTICS__) return;
  try {
    bootLog ??= nativeLog(newRunId('boot'), sendToNativeHandler);
    void bootLog.line(text);
  } catch {
    // Nothing left to report through.
  }
}

/** `selftest crashed: <section>: <name: message>`, the line every catch sends. */
export function reportCrash(section: string, err: unknown): void {
  bootLine(`selftest crashed: ${section}: ${describeError(err)}`);
}

if (__DIAGNOSTICS__) {
  bootLine(`boot ${__BUILD_STAMP__ || 'no stamp'}`);
  try {
    globalThis.addEventListener?.('error', (event: Event) => {
      reportCrash('uncaught error', (event as ErrorEvent).error ?? (event as ErrorEvent).message);
    });
    globalThis.addEventListener?.('unhandledrejection', (event: Event) => {
      reportCrash('unhandled rejection', (event as PromiseRejectionEvent).reason);
    });
  } catch (err) {
    reportCrash('installing error listeners', err);
  }
}
