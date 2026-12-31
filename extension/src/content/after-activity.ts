/**
 * Refresh right after you use a site, instead of waiting for the next periodic
 * check. Watches the page's own network requests (Resource Timing — URLs only,
 * never bodies) and, when one matches the site's "you just sent/generated
 * something" endpoint, calls `onActivity` a few times: some sites post the
 * charge a little later (ElevenLabs took 10–60 s in live tests).
 */
export const AFTER_ACTIVITY_MS = [5_000, 30_000, 90_000] as const;

/**
 * Whether the address change from `prev` to `next` means a new reply: Grok
 * sends from a Web Worker (invisible to Resource Timing, seen live
 * 2026-12-23) but puts each reply's id in the address as `?rid=`.
 */
export function newReplyId(prev: string, next: string): boolean {
  const rid = (href: string): string | null => {
    try {
      return new URL(href).searchParams.get('rid');
    } catch {
      return null;
    }
  };
  const after = rid(next);
  return after !== null && after !== rid(prev);
}

/** How often the address and status line are checked. */
const PAGE_CHECK_MS = 1_000;

/** Signals besides the page's own requests, for sites that send where Resource Timing can't see. */
export interface PageSignals {
  /** An address change that means a new reply (see newReplyId). */
  url?: (prev: string, next: string) => boolean;
  /**
   * Text one of the page's screen-reader status lines (role="status") changes
   * to while a reply runs: Grok Bot's only visible trace ("Working", seen
   * live 2026-12-23). Counts once per run of matching text. English only;
   * other languages fall back to the timed check.
   */
  status?: RegExp;
}

/** Whether any of the page's status lines matches. */
function statusMatches(pattern: RegExp): boolean {
  return Array.from(document.querySelectorAll('[role="status"]')).some((el) => pattern.test((el.textContent ?? '').trim()));
}

/** Returns a stop function (a page reader that retires stops watching). */
export function watchActivity(pattern: RegExp, onActivity: () => void, signals: PageSignals = {}): () => void {
  let timers: number[] = [];
  let observer: PerformanceObserver | null = null;
  let pageTimer: number | null = null;
  const fire = () => {
    timers.forEach((t) => window.clearTimeout(t));
    timers = AFTER_ACTIVITY_MS.map((ms) => window.setTimeout(onActivity, ms));
  };
  if (signals.url || signals.status) {
    let lastUrl = location.href;
    // Starts "seen" so a status line already showing on load isn't a new reply.
    let lastDone = signals.status ? statusMatches(signals.status) : false;
    pageTimer = window.setInterval(() => {
      let hit = false;
      if (signals.url) {
        const now = location.href;
        if (now !== lastUrl) {
          hit = signals.url(lastUrl, now);
          lastUrl = now;
        }
      }
      if (signals.status) {
        const done = statusMatches(signals.status);
        if (done && !lastDone) hit = true;
        lastDone = done;
      }
      if (hit) fire();
    }, PAGE_CHECK_MS);
  }
  try {
    observer = new PerformanceObserver((list) => {
      if (!list.getEntries().some((e) => pattern.test(e.name))) return;
      fire();
    });
    observer.observe({ type: 'resource', buffered: false });
  } catch {
    // No PerformanceObserver: the periodic refresh still covers it.
  }
  return () => {
    observer?.disconnect();
    if (pageTimer !== null) window.clearInterval(pageTimer);
    timers.forEach((t) => window.clearTimeout(t));
    timers = [];
  };
}
