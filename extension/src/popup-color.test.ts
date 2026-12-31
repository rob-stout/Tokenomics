import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { applyPopupColor, parsePopupColor } from './popup-color';

test('popup color: Full Color unless Neutral was chosen', () => {
  assert.equal(parsePopupColor('neutral'), 'neutral');
  for (const raw of ['full', 'transparent', '', 3, null, undefined]) assert.equal(parsePopupColor(raw), 'full');
});

test('popup color: Full Color leaves <html> untouched, so the popup renders as it always did', () => {
  const root = { dataset: {} as Record<string, string> } as unknown as HTMLElement;
  applyPopupColor(root, 'neutral');
  assert.equal(root.dataset.color, 'neutral');
  applyPopupColor(root, 'full');
  assert.equal('color' in root.dataset, false);
});
