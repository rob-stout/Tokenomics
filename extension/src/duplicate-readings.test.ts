import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { clearRecentReadings, DUPLICATE_WINDOW_MS, isDuplicateReading, rememberReading, resetDuplicateReadingsForTests } from './duplicate-readings';

const a = { provider: 'geminiConsumer', shortWindow: { utilization: 5 }, capturedAt: 1 };

test('duplicate readings: the same stored reading from the same tab moments later is a duplicate', () => {
  resetDuplicateReadingsForTests();
  assert.equal(isDuplicateReading('gemini:7', a, 1_000), false);
  rememberReading('gemini:7', a, 1_000);
  assert.equal(isDuplicateReading('gemini:7', { ...a, capturedAt: 2 }, 1_005), true, 'another copy, same numbers');
  assert.equal(isDuplicateReading('gemini:8', a, 1_006), false, 'another tab');
  assert.equal(isDuplicateReading('gemini:7', { ...a, shortWindow: { utilization: 6 } }, 1_007), false, 'new numbers');
  assert.equal(isDuplicateReading('gemini:7', a, 1_000 + DUPLICATE_WINDOW_MS), false, 'a later repeat is stored');
});

test('duplicate readings: a reading whose store failed is not remembered, so the next copy of it is stored', () => {
  resetDuplicateReadingsForTests();
  // First arrival: checked, then the store failed (nothing remembered).
  assert.equal(isDuplicateReading('suno:3', a, 1_000), false);
  assert.equal(isDuplicateReading('suno:3', a, 1_010), false, 'the retry from the other copy is stored');
});

test('duplicate readings: forgotten when consent is withdrawn (data deleted)', () => {
  resetDuplicateReadingsForTests();
  rememberReading('suno:3', a, 1_000);
  clearRecentReadings();
  assert.equal(isDuplicateReading('suno:3', a, 1_001), false);
});
