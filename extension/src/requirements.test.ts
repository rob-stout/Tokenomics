import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { macRequirement } from './requirements';
import { NATIVE_ONLY_PROVIDERS } from './popup/popup-logic';
import { PROVIDERS } from './types';

test('every Mac-only pool says it needs the Mac app, with the link; no other pool does', () => {
  for (const id of PROVIDERS) {
    const need = macRequirement(id);
    if (!NATIVE_ONLY_PROVIDERS.includes(id)) {
      assert.equal(need, null, id);
      continue;
    }
    assert.ok(need, id);
    assert.match(need.phrase, /^Needs the Mac app/);
    assert.ok(need.links.some((l) => l.label === 'Get the Mac app' && l.href === 'https://trytokenomics.com/#install'), id);
  }
});

test('Grok Bot also needs Cursor, and links to it', () => {
  const need = macRequirement('grokBot');
  assert.equal(need?.phrase, 'Needs the Mac app and Cursor');
  assert.deepEqual(need?.links.map((l) => l.label), ['Get the Mac app', 'Get Cursor']);
});
