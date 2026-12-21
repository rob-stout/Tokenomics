/**
 * Refresh right after you use a site, instead of waiting for the next periodic
 * check. Watches the page's own network requests (Resource Timing — URLs only,
 * never bodies) and, when one matches the site's "you just sent/generated
 * something" endpoint, calls `onActivity` a few times: some sites post the
 * charge a little later (ElevenLabs took 10–60 s in live tests).
 */
export const AFTER_ACTIVITY_MS = [5_000, 30_000, 90_000] as const;

/** Returns a stop function (a page reader that retires stops watching). */
export function watchActivity(pattern: RegExp, onActivity: () => void): () => void {
  let timers: number[] = [];
  let observer: PerformanceObserver | null = null;
  try {
    observer = new PerformanceObserver((list) => {
      if (!list.getEntries().some((e) => pattern.test(e.name))) return;
      timers.forEach((t) => window.clearTimeout(t));
      timers = AFTER_ACTIVITY_MS.map((ms) => window.setTimeout(onActivity, ms));
    });
    observer.observe({ type: 'resource', buffered: false });
  } catch {
    // No PerformanceObserver: the periodic refresh still covers it.
  }
  return () => {
    observer?.disconnect();
    timers.forEach((t) => window.clearTimeout(t));
    timers = [];
  };
}
