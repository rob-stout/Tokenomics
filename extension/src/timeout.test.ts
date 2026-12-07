import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { TimeoutError, withTimeout } from './timeout';

test('timeout: work that finishes in time passes its result through', async () => {
  assert.equal(await withTimeout('quick', 1_000, async () => 42), 42);
});

test('timeout: work that fails in time passes its error through', async () => {
  await assert.rejects(withTimeout('fails', 1_000, async () => { throw new RangeError('boom'); }), RangeError);
  // A synchronous throw is a rejection too, not an exception from withTimeout.
  await assert.rejects(withTimeout('throws', 1_000, () => { throw new RangeError('sync'); }), RangeError);
});

test('timeout: work that never settles rejects with TimeoutError naming the step, and the signal aborts', async () => {
  let signal: AbortSignal | null = null;
  const started = Date.now();
  await assert.rejects(
    withTimeout('generate encryption key', 20, (s) => {
      signal = s;
      return new Promise(() => undefined);
    }),
    (err: unknown) => err instanceof TimeoutError && err.name === 'TimeoutError' && err.step === 'generate encryption key' && err.ms === 20,
  );
  assert.ok(Date.now() - started < 1_000);
  assert.equal((signal as AbortSignal | null)?.aborted, true);
});

test('timeout: work that fails after the limit causes no unhandled rejection', async () => {
  const late = withTimeout('late', 10, () => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 30)));
  await assert.rejects(late, TimeoutError);
  // node:test fails the file on an unhandled rejection; give it time to surface.
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test('timeout: the signal stays un-aborted when the work wins', async () => {
  let signal: AbortSignal | null = null;
  await withTimeout('quick', 1_000, async (s) => {
    signal = s;
  });
  assert.equal((signal as AbortSignal | null)?.aborted, false);
});
