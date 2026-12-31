import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { SITE_OPENED_MIN_GAP_MS, watchSiteOpened } from './site-opened';

/** Just enough of `document` and `window` for the watcher. */
function fakePage(readyState: 'loading' | 'complete') {
  const listeners: Record<string, (() => void)[]> = {};
  const on = (type: string, fn: () => void) => (listeners[type] ??= []).push(fn);
  const doc = { readyState, visibilityState: 'visible', addEventListener: on };
  const win = { addEventListener: on };
  const g = globalThis as any;
  g.document = doc;
  g.window = win;
  return {
    doc,
    fire: (type: string) => listeners[type]?.forEach((fn) => fn()),
    restore: () => {
      delete g.document;
      delete g.window;
    },
  };
}

test('site opened: fires once the page has loaded, then at most once a minute on coming back', () => {
  const page = fakePage('loading');
  let now = 1_000_000;
  let sent = 0;
  try {
    watchSiteOpened(() => (sent += 1), () => now);
    assert.equal(sent, 0);
    page.fire('load');
    assert.equal(sent, 1);
    // Tab switching back and forth within the minute: no new read.
    now += 10_000;
    page.fire('visibilitychange');
    assert.equal(sent, 1);
    now += SITE_OPENED_MIN_GAP_MS;
    page.fire('visibilitychange');
    assert.equal(sent, 2);
    // Hidden again: nothing.
    now += SITE_OPENED_MIN_GAP_MS;
    page.doc.visibilityState = 'hidden';
    page.fire('visibilitychange');
    assert.equal(sent, 2);
  } finally {
    page.restore();
  }
});

test('site opened: a page that is already loaded fires straight away', () => {
  const page = fakePage('complete');
  let sent = 0;
  try {
    watchSiteOpened(() => (sent += 1), () => 5);
    assert.equal(sent, 1);
  } finally {
    page.restore();
  }
});
