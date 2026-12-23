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

/** How often the address is checked for a new reply id. */
const URL_CHECK_MS = 1_000;

/**
 * Returns a stop function (a page reader that retires stops watching).
 * `urlSignal`: also counts an address change it approves (see newReplyId).
 */
export function watchActivity(
  pattern: RegExp,
  onActivity: () => void,
  urlSignal?: (prev: string, next: string) => boolean,
): () => void {
  let timers: number[] = [];
  let observer: PerformanceObserver | null = null;
  let urlTimer: number | null = null;
  const fire = () => {
    timers.forEach((t) => window.clearTimeout(t));
    timers = AFTER_ACTIVITY_MS.map((ms) => window.setTimeout(onActivity, ms));
  };
  if (urlSignal) {
    let last = location.href;
    urlTimer = window.setInterval(() => {
      const now = location.href;
      if (now === last) return;
      const prev = last;
      last = now;
      if (urlSignal(prev, now)) fire();
    }, URL_CHECK_MS);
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
    if (urlTimer !== null) window.clearInterval(urlTimer);
    timers.forEach((t) => window.clearTimeout(t));
    timers = [];
  };
}
