import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { claimPageCopy, compareKeys, COPY_EVENT, COPY_LABEL, newCopyKey, pageClock } from './page-copy';

/** One document shared by every copy (every world in a page shares it). */
const page = () => new EventTarget();

test('page copy: a page with one copy never retires it, however often it checks', () => {
  const doc = page();
  const only = claimPageCopy(doc, 'suno', { key: '100.a' });
  for (let i = 0; i < 5; i += 1) assert.equal(only.isCurrent(), true);
  assert.equal(only.tookOver, false);
});

test('page copy: a newer copy takes over (same world or another: same document), and the old one retires for good', () => {
  const doc = page();
  const old = claimPageCopy(doc, 'suno', { key: '100.a' });
  let stopped = 0;
  old.onRetire(() => (stopped += 1));
  const injected = claimPageCopy(doc, 'suno', { key: '200.b' });
  assert.equal(stopped, 1, 'the old copy stopped as the new one announced');
  assert.equal(old.isCurrent(), false);
  assert.equal(injected.isCurrent(), true);
  assert.equal(injected.tookOver, true);
  // Nothing brings a retired copy back.
  claimPageCopy(doc, 'suno', { key: '050.c' });
  assert.equal(old.isCurrent(), false);
});

test('page copy: an older copy that starts late learns at once that it is not the newest', () => {
  const doc = page();
  const newer = claimPageCopy(doc, 'gemini', { key: '200.a' });
  const late = claimPageCopy(doc, 'gemini', { key: '100.z' });
  assert.equal(late.isCurrent(), false);
  assert.equal(newer.isCurrent(), true);
});

test('page copy: same-tick starts are settled by the random part', () => {
  const doc = page();
  const a = claimPageCopy(doc, 'suno', { key: '100.b' });
  const b = claimPageCopy(doc, 'suno', { key: '100.a' });
  assert.equal(a.isCurrent(), true);
  assert.equal(b.isCurrent(), false);
  assert.ok(compareKeys('100.b', '100.a') > 0);
  assert.ok(compareKeys('101.a', '100.z') > 0);
});

test('page copy: a copy that missed the first event converges at its next check', () => {
  const doc = page();
  const old = claimPageCopy(doc, 'suno', { key: '100.a' });
  // A newer copy whose first announcement never reached the old one.
  let dropped = false;
  const lossy = {
    addEventListener: doc.addEventListener.bind(doc),
    removeEventListener: doc.removeEventListener.bind(doc),
    dispatchEvent: (event: Event) => {
      if (!dropped) {
        dropped = true;
        return true;
      }
      return doc.dispatchEvent(event);
    },
  };
  const newer = claimPageCopy(lossy, 'suno', { key: '200.b' });
  assert.equal(old.isCurrent(), false, "its own check asks, and the newer copy answers");
  assert.equal(newer.isCurrent(), true);
});

test('page copy: sites never interfere, and foreign or malformed events are ignored', () => {
  const doc = page();
  const relay = claimPageCopy(doc, 'gemini-relay', { key: '100.a' });
  claimPageCopy(doc, 'gemini-main', { key: '200.a' });
  claimPageCopy(doc, 'suno', { key: '300.a' });
  for (const detail of ['gemini-relay|here|abc', 'gemini-relay|here', { evil: true }, 'gemini-relay|boom|999.a']) {
    doc.dispatchEvent(new CustomEvent(COPY_EVENT, { detail }));
  }
  assert.equal(relay.isCurrent(), true);
});

test('page copy: keys are time-ordered strings', () => {
  assert.match(newCopyKey(123, () => 0.5), /^123\.[a-z0-9]+$/);
});

test('page copy: keys come from the page clock, so a wall-clock step back cannot make a newer copy look older', () => {
  const realNow = Date.now;
  try {
    const first = newCopyKey();
    Date.now = () => realNow() - 3_600_000; // the clock is set back an hour
    const later = newCopyKey();
    assert.ok(compareKeys(later, first) >= 0, `${later} vs ${first}`);
  } finally {
    Date.now = realNow;
  }
  assert.ok(pageClock() > 0);
});

test('page copy: event details carry one-letter labels only', () => {
  const doc = page();
  const seen: string[] = [];
  doc.addEventListener(COPY_EVENT, (e) => seen.push((e as CustomEvent).detail as string));
  claimPageCopy(doc, COPY_LABEL.suno, { key: '100.a' });
  assert.deepEqual(seen, ['c|here|100.a']);
  assert.ok(Object.values(COPY_LABEL).every((l) => /^[a-z]$/.test(l)));
});
