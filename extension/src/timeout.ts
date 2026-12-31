/**
 * Time limits for steps that can stall without ever failing. Safari's
 * extension service worker has been seen to leave a key save waiting forever
 * (docs/bug-audit/safari-crypto-timeouts.md), and one stalled promise there
 * used to hold up every later save, decrypt and poll that touched a key.
 */

/** A step that didn't finish in time. Callers treat it like any other failure. */
export class TimeoutError extends Error {
  override readonly name = 'TimeoutError';

  constructor(
    readonly step: string,
    readonly ms: number,
  ) {
    super(`${step} took longer than ${ms} ms`);
  }
}

/**
 * Runs `work` and rejects with TimeoutError if it hasn't settled after `ms`.
 * The signal aborts at the same moment, so work that can be cancelled (an
 * IndexedDB transaction) is undone rather than finishing late.
 */
export function withTimeout<T>(step: string, ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new TimeoutError(step, ms);
      controller.abort(err);
      reject(err);
    }, ms);
  });
  let running: Promise<T>;
  try {
    running = work(controller.signal);
  } catch (err) {
    running = Promise.reject(err);
  }
  return Promise.race([running, expired]).finally(() => clearTimeout(timer));
}
