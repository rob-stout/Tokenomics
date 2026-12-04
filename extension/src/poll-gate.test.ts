import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { skipForBackoff } from './poll-gate';

test('D9: an activity poll is skipped while backed off; only manual refresh bypasses', () => {
  const now = 1_000_000;
  const active = { until: now + 60_000, nextDelayMs: 600_000 };
  const expired = { until: now - 1, nextDelayMs: 600_000 };
  assert.equal(skipForBackoff('activity', active, now), true);
  assert.equal(skipForBackoff('alarm', active, now), true);
  assert.equal(skipForBackoff('install', active, now), true);
  assert.equal(skipForBackoff('manual', active, now), false);
  assert.equal(skipForBackoff('activity', expired, now), false);
  assert.equal(skipForBackoff('activity', null, now), false);
});
