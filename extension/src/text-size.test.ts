import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { applyTextSize, DEFAULT_TEXT_SIZE, parseTextSize, TEXT_SCALE } from './text-size';

test('text size: the Mac ladder, Compact by default', () => {
  assert.equal(DEFAULT_TEXT_SIZE, 'compact');
  assert.equal(parseTextSize('medium'), 'medium');
  assert.equal(parseTextSize('large'), 'large');
  assert.deepEqual(TEXT_SCALE, { compact: 1, medium: 1.15, large: 1.3 });
});

test('text size: anything else, including a pre-release "default", is Compact', () => {
  for (const raw of ['default', 'huge', '', 3, null, undefined, { size: 'large' }]) {
    assert.equal(parseTextSize(raw), 'compact');
  }
});

test('text size: Compact leaves <html> untouched, so the popup renders as it always did', () => {
  const root = { dataset: {} as Record<string, string> } as unknown as HTMLElement;
  applyTextSize(root, 'large');
  assert.equal(root.dataset.textSize, 'large');
  applyTextSize(root, 'compact');
  assert.equal('textSize' in root.dataset, false);
});
