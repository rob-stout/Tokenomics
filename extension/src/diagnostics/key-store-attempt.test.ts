import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { memoryArea } from '../secrets';
import {
  autoKeyStoreRepeatSkip,
  BACKGROUND_ATTEMPT_KEY,
  beginAttempt,
  clearAttempts,
  finishAttempt,
  PAGE_ATTEMPT_KEY,
  readAttempt,
  type AttemptArea,
} from './key-store-attempt';
import { formatLine, prefixed, skippedKeyStoreChecks, type CheckResult } from './report';

const AT = Date.UTC(2026, 11, 6, 10, 0, 0);

test('key-store attempt: the first run saves an unfinished marker before running', async () => {
  const area = memoryArea();
  assert.deepEqual(await beginAttempt(area, BACKGROUND_ATTEMPT_KEY, 'auto-1', AT), { run: true });
  assert.deepEqual(await readAttempt(area, BACKGROUND_ATTEMPT_KEY), { at: AT, runId: 'auto-1', finished: false });
});

test('key-store attempt: an attempt that never finished blocks the next run and stays in place', async () => {
  const area = memoryArea();
  await beginAttempt(area, BACKGROUND_ATTEMPT_KEY, 'auto-1', AT);
  // The extension froze here: finishAttempt never ran.
  assert.deepEqual(await beginAttempt(area, BACKGROUND_ATTEMPT_KEY, 'auto-2', AT + 60_000), {
    run: false,
    reason: 'an earlier attempt never finished (auto-1, 2026-12-06T10:00:00.000Z)',
  });
  assert.deepEqual(await readAttempt(area, BACKGROUND_ATTEMPT_KEY), { at: AT, runId: 'auto-1', finished: false });
});

test('key-store attempt: the skip lines name each check and the stuck run', async () => {
  const area = memoryArea();
  await beginAttempt(area, BACKGROUND_ATTEMPT_KEY, 'auto-1', AT);
  const decision = await beginAttempt(area, BACKGROUND_ATTEMPT_KEY, 'auto-2', AT);
  assert.equal(decision.run, false);
  if (decision.run) return;
  const lines = prefixed('worker', skippedKeyStoreChecks(decision.reason)).map((r: CheckResult) => formatLine(r));
  assert.equal(lines.length, 5);
  assert.equal(
    lines[1],
    'worker.idb.cryptoKey.put: skip — an earlier attempt never finished (auto-1, 2026-12-06T10:00:00.000Z) (0 ms)',
  );
});

test('key-store attempt: a finished attempt (pass or fail) lets the next run start', async () => {
  for (const ok of [true, false]) {
    const area = memoryArea();
    await beginAttempt(area, BACKGROUND_ATTEMPT_KEY, 'auto-1', AT);
    await finishAttempt(area, BACKGROUND_ATTEMPT_KEY, 'auto-1', ok, AT + 5_000);
    assert.deepEqual(await readAttempt(area, BACKGROUND_ATTEMPT_KEY), { at: AT, runId: 'auto-1', finished: true, ok });
    assert.deepEqual(await beginAttempt(area, BACKGROUND_ATTEMPT_KEY, 'auto-2', AT + 60_000), { run: true });
  }
});

test('key-store attempt: page and background markers are separate', async () => {
  const area = memoryArea();
  await beginAttempt(area, PAGE_ATTEMPT_KEY, 'page-1', AT);
  assert.deepEqual(await beginAttempt(area, BACKGROUND_ATTEMPT_KEY, 'page-1-bg-keystore', AT), { run: true });
  assert.equal((await beginAttempt(area, PAGE_ATTEMPT_KEY, 'page-2', AT)).run, false);
});

test('key-store attempt: retry clears both markers', async () => {
  const area = memoryArea();
  await beginAttempt(area, PAGE_ATTEMPT_KEY, 'page-1', AT);
  await beginAttempt(area, BACKGROUND_ATTEMPT_KEY, 'auto-1', AT);
  await clearAttempts(area);
  assert.equal(await readAttempt(area, PAGE_ATTEMPT_KEY), null);
  assert.equal(await readAttempt(area, BACKGROUND_ATTEMPT_KEY), null);
  assert.deepEqual(await beginAttempt(area, PAGE_ATTEMPT_KEY, 'page-2', AT), { run: true });
});

test('key-store attempt: a marker that cannot be saved means the checks do not run', async () => {
  const area = memoryArea();
  const failing: AttemptArea = {
    get: (key) => area.get(key),
    set: () => Promise.reject(new Error('quota exceeded')),
    remove: (key) => area.remove(key),
  };
  assert.deepEqual(await beginAttempt(failing, BACKGROUND_ATTEMPT_KEY, 'auto-1', AT), {
    run: false,
    reason: 'could not save the attempt marker first (Error: quota exceeded)',
  });
  // Finishing never throws, even when it can't save.
  await finishAttempt(failing, BACKGROUND_ATTEMPT_KEY, 'auto-1', true);
});

test('key-store attempt: a damaged marker is ignored, not trusted', async () => {
  const area = memoryArea();
  await area.set({ [BACKGROUND_ATTEMPT_KEY]: 'not an object' });
  assert.equal(await readAttempt(area, BACKGROUND_ATTEMPT_KEY), null);
  await area.set({ [BACKGROUND_ATTEMPT_KEY]: { at: 'soon', runId: 3 } });
  assert.deepEqual(await beginAttempt(area, BACKGROUND_ATTEMPT_KEY, 'auto-1', AT), { run: true });
});

test('key-store attempt: automatic runs repeat the checks at most once per background start', () => {
  const finished = { at: AT, runId: 'auto-1', finished: true, ok: true };
  assert.equal(autoKeyStoreRepeatSkip(null, false), null);
  assert.equal(autoKeyStoreRepeatSkip(finished, false), null, 'first run after a start');
  assert.equal(
    autoKeyStoreRepeatSkip(finished, true),
    'already ran since the background started (auto-1, passed)',
  );
  assert.equal(
    autoKeyStoreRepeatSkip({ ...finished, ok: false }, true),
    'already ran since the background started (auto-1, did not pass)',
  );
  // Cleared by "Retry key storage check": runs again even in the same start.
  assert.equal(autoKeyStoreRepeatSkip(null, true), null);
});
