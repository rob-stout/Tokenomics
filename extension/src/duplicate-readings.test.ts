import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { DUPLICATE_WINDOW_MS, isDuplicateReading, resetDuplicateReadingsForTests } from './duplicate-readings';

test('duplicate readings: the same reading from the same tab moments later is a duplicate', () => {
  resetDuplicateReadingsForTests();
  const a = { provider: 'geminiConsumer', shortWindow: { utilization: 5 }, capturedAt: 1 };
  assert.equal(isDuplicateReading('gemini:7', a, 1_000), false);
  assert.equal(isDuplicateReading('gemini:7', { ...a, capturedAt: 2 }, 1_005), true, 'another copy, same numbers');
  assert.equal(isDuplicateReading('gemini:8', a, 1_006), false, 'another tab');
  assert.equal(isDuplicateReading('gemini:7', { ...a, shortWindow: { utilization: 6 } }, 1_007), false, 'new numbers');
  assert.equal(isDuplicateReading('gemini:7', { ...a, shortWindow: { utilization: 6 } }, 1_007 + DUPLICATE_WINDOW_MS), false, 'a later repeat is stored');
});
