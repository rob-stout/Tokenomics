/**
 * The ISOLATED-world relay's logic for Gemini (wired up by gemini-watch.ts):
 * forwards the MAIN-world script's GEMINI_USAGE posts to the background, and
 * runs "read now" through the MAIN-world script. Browser APIs are passed in,
 * so it runs under node tests with a fake window.
 */

import type { ProviderUsageSnapshot } from '../snapshot';
import { MAIN_HOP_TIMEOUT_MS, relayToBackground, type PageReadOutcome, type RelayReport } from '../page-readers';
import { readThroughMainWorld, type MessageWindow } from './main-world-read';

export interface GeminiRelayDeps {
  win: MessageWindow;
  tag: string;
  hasConsent: () => Promise<boolean>;
  /** `runtime.sendMessage` with the GEMINI_USAGE message. */
  sendUsage: (snapshot: ProviderUsageSnapshot, shape?: unknown) => Promise<unknown>;
  mainHopTimeoutMs?: number;
}

export interface GeminiRelay {
  /** The window `message` listener. */
  onWindowMessage(event: MessageEvent): void;
  /** "Read now": how each hop went (the caller adds the site). */
  readNow(): Promise<Omit<PageReadOutcome, 'site'>>;
}

export function createGeminiRelay(deps: GeminiRelayDeps): GeminiRelay {
  // The latest snapshot relay, so a "read now" answer can wait for it to land.
  let lastRelay: Promise<RelayReport> = Promise.resolve({ relay: 'skipped' });

  /** Never rejects. A failure is kept (not thrown) so "read now" can report it. */
  async function relaySnapshot(snapshot: ProviderUsageSnapshot, shape?: unknown): Promise<RelayReport> {
    // Nothing leaves the page until the user agrees on the consent screen.
    if (!(await deps.hasConsent().catch(() => false))) return { relay: 'skipped' };
    // A failure (e.g. the background asleep) waits for the next 5-min timer
    // tick in gemini-main.ts.
    return relayToBackground(() => deps.sendUsage(snapshot, shape));
  }

  return {
    onWindowMessage(event) {
      if (event.source !== deps.win) return;
      const data = event.data as { tag?: string; kind?: string; snapshot?: ProviderUsageSnapshot; shape?: unknown } | null;
      if (data?.tag !== deps.tag || data.kind !== 'GEMINI_USAGE' || !data.snapshot) return;
      // `shape`: self-test builds only (gemini-main.ts); checked again in the background.
      lastRelay = relaySnapshot(data.snapshot, data.shape);
    },
    async readNow() {
      const asked = await readThroughMainWorld(
        deps.win,
        deps.tag,
        deps.hasConsent,
        deps.mainHopTimeoutMs ?? MAIN_HOP_TIMEOUT_MS,
      );
      // GEMINI_USAGE is posted before READ_DONE, so lastRelay is this read's.
      // `none` from an answering MAIN script: a copy from an older build (its
      // page guard keeps a newer one from starting), which may have posted.
      const posted = asked.read === 'ok' || (asked.mainWorld === 'answered' && asked.read === 'none');
      const relay: RelayReport = posted ? await lastRelay : { relay: 'skipped' };
      return { ...asked, ...relay };
    },
  };
}
