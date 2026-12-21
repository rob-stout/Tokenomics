import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createGeminiRelay } from './gemini-relay';
import type { MessageWindow } from './main-world-read';
import type { ProviderUsageSnapshot } from '../snapshot';

const TAG = '__tag__';
const SNAPSHOT = { provider: 'geminiConsumer', capturedAt: 1 } as unknown as ProviderUsageSnapshot;

/**
 * A page window with the relay listening, and `main` standing in for the
 * MAIN-world script: it sees every posted message and may post back. Window
 * messages are delivered asynchronously and in order, as in a browser.
 */
function page(main: (data: Record<string, unknown>, post: (d: unknown) => void) => void) {
  const listeners = new Set<(e: MessageEvent) => void>();
  const win: MessageWindow = {
    addEventListener: (_t, fn) => void listeners.add(fn),
    removeEventListener: (_t, fn) => void listeners.delete(fn),
    postMessage: (data) => deliver(data),
  };
  function deliver(data: unknown) {
    setTimeout(() => {
      for (const fn of [...listeners]) fn({ source: win, data } as MessageEvent);
      main(data as Record<string, unknown>, (d) => deliver(d));
    }, 0);
  }
  return { win, listeners, deliver };
}

/** MAIN reads successfully: posts the usage, then READ_DONE. */
const mainReadsOk = (data: Record<string, unknown>, post: (d: unknown) => void) => {
  if (data.kind !== 'READ_NOW') return;
  post({ tag: TAG, kind: 'GEMINI_USAGE', snapshot: SNAPSHOT });
  post({ tag: TAG, kind: 'READ_DONE', id: data.id, read: 'ok' });
};

function relayFor(main: Parameters<typeof page>[0], opts: { consent?: boolean; sendUsage?: () => Promise<unknown> } = {}) {
  const p = page(main);
  const sends: ProviderUsageSnapshot[] = [];
  const relay = createGeminiRelay({
    win: p.win,
    tag: TAG,
    hasConsent: async () => opts.consent ?? true,
    sendUsage: async (s) => {
      sends.push(s);
      return opts.sendUsage?.();
    },
    mainHopTimeoutMs: 50,
  });
  p.listeners.add((e) => relay.onWindowMessage(e));
  return { relay, sends, win: p.win };
}

test('gemini relay: read now waits for this read’s relay to land and reports it', async () => {
  let landed = false;
  const r = relayFor(mainReadsOk, {
    sendUsage: () => new Promise((resolve) => setTimeout(() => {
      landed = true;
      resolve({ kind: 'ACK' });
    }, 20)),
  });
  const outcome = await r.relay.readNow();
  assert.equal(landed, true, 'the answer comes after the reading reached the background');
  assert.deepEqual(outcome, { consent: true, mainWorld: 'answered', read: 'ok', relay: 'ok' });
  assert.deepEqual(r.sends, [SNAPSHOT]);
});

test('gemini relay: a relay the background refuses is reported, not thrown', async () => {
  const r = relayFor(mainReadsOk, { sendUsage: () => Promise.reject(new Error('Receiving end does not exist.')) });
  assert.deepEqual(await r.relay.readNow(), {
    consent: true,
    mainWorld: 'answered',
    read: 'ok',
    relay: 'failed',
    relayError: 'Error: Receiving end does not exist.',
  });
});

test('gemini relay: a read that did not post skips the relay', async () => {
  const r = relayFor((data, post) => {
    if (data.kind === 'READ_NOW') post({ tag: TAG, kind: 'READ_DONE', id: data.id, read: 'http-400' });
  });
  assert.deepEqual(await r.relay.readNow(), { consent: true, mainWorld: 'answered', read: 'http-400', relay: 'skipped' });
  assert.equal(r.sends.length, 0);
});

test('gemini relay: no MAIN-world script → timeout within its budget; no consent → nothing asked', async () => {
  const started = Date.now();
  assert.deepEqual(await relayFor(() => undefined).relay.readNow(), {
    consent: true,
    mainWorld: 'timeout',
    read: 'none',
    relay: 'skipped',
  });
  assert.ok(Date.now() - started < 1_000);
  const r = relayFor(mainReadsOk, { consent: false });
  assert.deepEqual(await r.relay.readNow(), { consent: false, mainWorld: 'not-asked', read: 'none', relay: 'skipped' });
});

test('gemini relay: the page’s own posts (timer reads) are relayed only with consent and from its window', async () => {
  const yes = relayFor(() => undefined);
  const no = relayFor(() => undefined, { consent: false });
  const usage = { tag: TAG, kind: 'GEMINI_USAGE', snapshot: SNAPSHOT };
  yes.relay.onWindowMessage({ source: yes.win, data: usage } as MessageEvent);
  yes.relay.onWindowMessage({ source: {}, data: usage } as MessageEvent);
  yes.relay.onWindowMessage({ source: yes.win, data: { ...usage, tag: 'other' } } as MessageEvent);
  no.relay.onWindowMessage({ source: no.win, data: usage } as MessageEvent);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(yes.sends.length, 1);
  assert.equal(no.sends.length, 0);
});

test('gemini relay: an old MAIN copy from before READ_NOW still gets its timer readings through; Refresh degrades to main timeout', async () => {
  // The old copy ignores READ_NOW; its 5-minute timer posts on its own.
  const r = relayFor(() => undefined);
  r.relay.onWindowMessage({ source: r.win, data: { tag: TAG, kind: 'GEMINI_USAGE', snapshot: SNAPSHOT } } as MessageEvent);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(r.sends, [SNAPSHOT], 'the timer reading reaches the background through the new relay');
  assert.deepEqual(await r.relay.readNow(), { consent: true, mainWorld: 'timeout', read: 'none', relay: 'skipped' });
});
