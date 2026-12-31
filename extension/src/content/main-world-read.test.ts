import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readDoneId, readDoneResult, readNowId, readThroughMainWorld, type MessageWindow } from './main-world-read';

const TAG = '__tag__';

/**
 * A window whose messages are delivered synchronously to its listeners.
 * `main` stands in for the MAIN-world script: it sees every posted message
 * and may answer.
 */
function fakeWindow(main: (data: Record<string, unknown>, post: (d: unknown) => void) => void = () => undefined) {
  const listeners = new Set<(e: MessageEvent) => void>();
  const posted: Record<string, unknown>[] = [];
  const win: MessageWindow = {
    addEventListener: (_type, fn) => void listeners.add(fn),
    removeEventListener: (_type, fn) => void listeners.delete(fn),
    postMessage: (data) => {
      posted.push(data as Record<string, unknown>);
      queueMicrotask(() => main(data as Record<string, unknown>, deliver));
    },
  };
  function deliver(data: unknown, source: unknown = win) {
    for (const fn of [...listeners]) fn({ source, data } as MessageEvent);
  }
  return { win, posted, listeners, deliver };
}

const answersDone = (data: Record<string, unknown>, post: (d: unknown) => void) => {
  if (data.kind === 'READ_NOW') post({ tag: TAG, kind: 'READ_DONE', id: data.id, read: 'http-500' });
};

test('read now (ISOLATED): without consent the MAIN script is never asked', async () => {
  const f = fakeWindow(answersDone);
  assert.deepEqual(await readThroughMainWorld(f.win, TAG, async () => false, 1_000), {
    consent: false,
    mainWorld: 'not-asked',
    read: 'none',
  });
  assert.equal(f.posted.length, 0, 'no READ_NOW before the user agreed');
  assert.equal(f.listeners.size, 0);
});

test('read now (ISOLATED): a consent check that throws counts as no consent', async () => {
  const f = fakeWindow(answersDone);
  const failing = () => Promise.reject(new Error('storage unavailable'));
  assert.equal((await readThroughMainWorld(f.win, TAG, failing, 1_000)).consent, false);
  assert.equal(f.posted.length, 0);
});

test('read now (ISOLATED): with consent it asks MAIN and resolves on its READ_DONE', async () => {
  const f = fakeWindow(answersDone);
  assert.deepEqual(await readThroughMainWorld(f.win, TAG, async () => true, 1_000), {
    consent: true,
    mainWorld: 'answered',
    read: 'http-500',
  });
  assert.equal(f.posted.length, 1);
  assert.equal(f.posted[0]?.kind, 'READ_NOW');
  assert.equal(typeof f.posted[0]?.id, 'string');
  assert.equal(f.listeners.size, 0, 'its listener is removed once answered');
});

test('read now (ISOLATED): no MAIN script → false after the timeout, listener removed', async () => {
  const f = fakeWindow();
  const started = Date.now();
  assert.deepEqual(await readThroughMainWorld(f.win, TAG, async () => true, 30), {
    consent: true,
    mainWorld: 'timeout',
    read: 'none',
  });
  assert.ok(Date.now() - started < 1_000);
  assert.equal(f.listeners.size, 0);
});

test('read now (ISOLATED): a READ_DONE with another id, tag or source does not end the wait', async () => {
  const f = fakeWindow((data, post) => {
    if (data.kind !== 'READ_NOW') return;
    post({ tag: TAG, kind: 'READ_DONE', id: 'someone-else' });
    post({ tag: 'other', kind: 'READ_DONE', id: data.id });
  });
  const stranger = {};
  const waiting = readThroughMainWorld(f.win, TAG, async () => true, 50);
  await new Promise((resolve) => setTimeout(resolve, 5));
  f.deliver({ tag: TAG, kind: 'READ_DONE', id: f.posted[0]?.id }, stranger);
  assert.equal((await waiting).mainWorld, 'timeout');
});

test('read now: message parsing only accepts our tag, kind and a string id', () => {
  assert.equal(readNowId({ tag: TAG, kind: 'READ_NOW', id: 'a' }, TAG), 'a');
  assert.equal(readNowId({ tag: TAG, kind: 'READ_NOW' }, TAG), null);
  assert.equal(readNowId({ tag: 'x', kind: 'READ_NOW', id: 'a' }, TAG), null);
  assert.equal(readNowId({ tag: TAG, kind: 'GO', id: 'a' }, TAG), null);
  assert.equal(readDoneId({ tag: TAG, kind: 'READ_DONE', id: 'a' }, TAG), 'a');
  assert.equal(readDoneId({ tag: TAG, kind: 'READ_NOW', id: 'a' }, TAG), null);
  assert.equal(readDoneId(null, TAG), null);
  assert.equal(readDoneResult({ read: 'no-tokens' }), 'no-tokens');
  assert.equal(readDoneResult({}), 'none', 'an older MAIN script sends no status');
  assert.equal(readDoneResult(null), 'none');
  assert.equal(readDoneResult({ read: 'http-503' }), 'http-503');
  // The page can post on this channel too: its text never passes through.
  assert.equal(readDoneResult({ read: 42 }), 'invalid');
  assert.equal(readDoneResult({ read: 'user@example.com' }), 'invalid');
  assert.equal(readDoneResult({ read: 'ok; drop table' }), 'invalid');
});
