/**
 * The background's own self-test runs (`--diagnostics` builds only): once when
 * the background starts and then every 3 minutes on an alarm, each sent to
 * the Mac's unified log (native-log.ts) so it can be read without the page.
 *
 * Safari's background is non-persistent: it unloads when idle and starts
 * again for every alarm (the bridge heartbeat wakes it each minute). So
 * "at start-up" is gated on the time of the last run, kept in
 * storage.session (cleared when the extension is turned off or the browser
 * quits), or every wake would start another run.
 */

import browser from 'webextension-polyfill';
import { runAutoSelfTest } from './checks';
import { bootLine, reportCrash } from './boot';

export const SELF_TEST_ALARM = 'tokenomics-selftest';
export const SELF_TEST_PERIOD_MIN = 3;
/** A little under the period, so an alarm that fires early still runs. */
export const SELF_TEST_MIN_GAP_MS = 150_000;
const LAST_RUN_KEY = 'tokenomicsSelfTestAutoAt';

/** Whether an automatic run is due, given when the last one started. */
export function autoRunDue(lastStartedAt: unknown, now: number): boolean {
  if (typeof lastStartedAt !== 'number' || !Number.isFinite(lastStartedAt)) return true;
  // A clock set back would otherwise block runs until it caught up.
  return now - lastStartedAt >= SELF_TEST_MIN_GAP_MS || now < lastStartedAt;
}

interface SessionLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

function sessionArea(): SessionLike | null {
  return (browser.storage as unknown as { session?: SessionLike }).session ?? null;
}

let running = false;

/** Runs one automatic self-test if one is due. Never throws. */
export async function maybeRunAutoSelfTest(now: number = Date.now()): Promise<void> {
  if (running) return;
  running = true;
  try {
    const session = sessionArea();
    const last = session ? (await session.get(LAST_RUN_KEY))[LAST_RUN_KEY] : undefined;
    if (!autoRunDue(last, now)) {
      bootLine(`auto: not due (last run ${typeof last === 'number' ? Math.round((now - last) / 1000) : '?'} s ago)`);
      return;
    }
    await session?.set({ [LAST_RUN_KEY]: now });
    await runAutoSelfTest();
  } catch (err) {
    console.warn('[tokenomics] automatic self-test failed', err);
    reportCrash('automatic run', err);
  } finally {
    running = false;
  }
}

/** Creates the alarm once: re-creating it on every wake would keep pushing it back. */
export async function scheduleAutoSelfTest(): Promise<void> {
  if (await browser.alarms.get(SELF_TEST_ALARM)) return;
  await browser.alarms.create(SELF_TEST_ALARM, { periodInMinutes: SELF_TEST_PERIOD_MIN });
}
