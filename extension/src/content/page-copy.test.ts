import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { claimPageCopy, type AttributeRoot } from './page-copy';

function root(): AttributeRoot & { attrs: Record<string, string> } {
  const attrs: Record<string, string> = {};
  return { attrs, getAttribute: (n) => attrs[n] ?? null, setAttribute: (n, v) => void (attrs[n] = v) };
}

test('page copy: the first copy holds the page', () => {
  const doc = { documentElement: root() };
  const a = claimPageCopy(doc, 'data-x', 'a');
  assert.equal(a.tookOver, false);
  assert.equal(a.isCurrent(), true);
});

test('page copy: a newer copy takes over from one that still looks alive (same world or another), and the old one retires for good', () => {
  // Both worlds see the same <html>; neither copy's own liveness matters.
  const doc = { documentElement: root() };
  const old = claimPageCopy(doc, 'data-x', 'old');
  const injected = claimPageCopy(doc, 'data-x', 'new');
  assert.equal(injected.tookOver, true);
  assert.equal(injected.isCurrent(), true);
  assert.equal(old.isCurrent(), false, 'the old copy stops reading');
  // Even if something wrote its token back later, a retired copy stays retired.
  doc.documentElement.setAttribute('data-x', 'old');
  assert.equal(old.isCurrent(), false);
});

test('page copy: a copy started before <html> existed claims at its first check', () => {
  const doc: { documentElement: ReturnType<typeof root> | null } = { documentElement: null };
  const early = claimPageCopy(doc, 'data-x', 'early');
  assert.equal(early.isCurrent(), true);
  doc.documentElement = root();
  assert.equal(early.isCurrent(), true);
  assert.equal(doc.documentElement.attrs['data-x'], 'early');
  claimPageCopy(doc, 'data-x', 'later');
  assert.equal(early.isCurrent(), false);
});

test('page copy: separate attributes never interfere (relay vs MAIN vs Suno)', () => {
  const doc = { documentElement: root() };
  const relay = claimPageCopy(doc, 'data-relay', 'r');
  const main = claimPageCopy(doc, 'data-main', 'm');
  assert.equal(relay.isCurrent(), true);
  assert.equal(main.isCurrent(), true);
});
