/**
 * Newest copy wins: which copy of a page-reader script in a page is the one
 * that runs.
 *
 * Copies pile up: an extension update or reload cuts the old content script
 * off without removing it, and the background then injects a fresh copy into
 * a tab that stopped answering (reattach.ts), in the same world as the old
 * one or in another (Chrome always uses a fresh one). Seen live in Safari
 * 27.2: a cut-off copy still reports `browser.runtime.id`, so "is the old
 * copy alive?" can't be answered from inside the page.
 *
 * So the copies settle it among themselves with events on `document`, which
 * every world in the page shares, leaving nothing in the DOM:
 *   - each copy has a key: its start time on the page's monotonic clock
 *     (pageClock), then a random tiebreak;
 *   - on start it announces its key; a copy hearing a strictly newer key
 *     retires (and says so, so the newer one knows it took over); a copy
 *     hearing an older key announces its own back, so an older copy that
 *     started late (or missed the first event) learns it is not the newest;
 *   - before each read or answer a copy asks "who's here?", and every live
 *     copy announces again: on-demand convergence, no timers.
 * A copy only ever retires on hearing another, newer key, so a page with one
 * copy can't retire it. An injected copy starts after the one it replaces,
 * so it is newer by construction.
 *
 * The event detail is a plain string (it crosses isolated worlds). The
 * event name is neutral, and a page that forges one can at worst stop our
 * reading in that tab, which it could already do by other means.
 *
 * Pure: the event target and event factory are passed in, so it can be
 * bundled into MAIN-world scripts and tested.
 */

/** The shared event's name: neutral, no product name. */
export const COPY_EVENT = 'x-copy-sync';

export interface CopyTarget {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
  dispatchEvent(event: Event): boolean;
}

export interface PageCopy {
  /** This copy's key (diagnostics only). */
  readonly token: string;
  /** True once an older copy has said it gave way to this one. */
  readonly tookOver: boolean;
  /**
   * Whether this copy still runs the page: asks the other copies first, so
   * a newer one that started unheard is found now. False for good once lost.
   */
  isCurrent(): boolean;
  /** Called once, when this copy retires. */
  onRetire(callback: () => void): void;
}

type Kind = 'here' | 'ask' | 'yield';

/** `<label>|<kind>|<time>.<random>`: plain string, a one-letter label, timing and randomness. */
function encode(site: string, kind: Kind, key: string): string {
  return `${site}|${kind}|${key}`;
}

function decode(detail: unknown, site: string): { kind: Kind; key: string } | null {
  if (typeof detail !== 'string') return null;
  const [s, kind, key] = detail.split('|');
  if (s !== site || (kind !== 'here' && kind !== 'ask' && kind !== 'yield') || !key || !/^\d+\.[a-z0-9]+$/.test(key)) {
    return null;
  }
  return { kind, key };
}

/** Positive when `a` is newer than `b`: start time first, then the tiebreak. */
export function compareKeys(a: string, b: string): number {
  const [ta = '', ra = ''] = a.split('.');
  const [tb = '', rb = ''] = b.split('.');
  const dt = Number(ta) - Number(tb);
  if (dt !== 0) return dt;
  return ra < rb ? -1 : ra > rb ? 1 : 0;
}

/**
 * The page's own clock in whole microseconds: `performance.now()` counts from
 * the document's start, is the same in every world of that document, and
 * never steps back with the wall clock (a copy injected after a clock change
 * must still be the newest). Wall-clock milliseconds only where there is no
 * `performance` (tests).
 */
export function pageClock(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? Math.floor(perf.now() * 1000) : Date.now();
}

export function newCopyKey(now: number = pageClock(), random: () => number = Math.random): string {
  return `${Math.max(0, Math.floor(now))}.${random().toString(36).slice(2, 10) || '0'}`;
}

/**
 * The short, neutral labels each script passes as `site`: a page listening to
 * the event learns nothing descriptive from them.
 */
export const COPY_LABEL = { geminiMain: 'a', geminiRelay: 'b', suno: 'c' } as const;

export function claimPageCopy(
  target: CopyTarget,
  site: string,
  {
    key = newCopyKey(),
    makeEvent = (detail: string) => new CustomEvent(COPY_EVENT, { detail }),
  }: { key?: string; makeEvent?: (detail: string) => Event } = {},
): PageCopy {
  let retired = false;
  let tookOver = false;
  const onRetired: (() => void)[] = [];
  const send = (kind: Kind) => target.dispatchEvent(makeEvent(encode(site, kind, key)));

  const retire = (): void => {
    if (retired) return;
    retired = true;
    target.removeEventListener(COPY_EVENT, listener);
    send('yield');
    for (const callback of onRetired.splice(0)) {
      try {
        callback();
      } catch {
        // Stopping is best effort; the copy is quiet either way.
      }
    }
  };

  function listener(event: Event): void {
    if (retired) return;
    const heard = decode((event as CustomEvent<unknown>).detail, site);
    if (!heard || heard.key === key) return;
    const order = compareKeys(heard.key, key);
    if (heard.kind === 'yield') {
      if (order < 0) tookOver = true;
      return;
    }
    if (order > 0) {
      retire();
      return;
    }
    // An older copy announced or asked: tell it a newer one is here.
    if (heard.kind === 'here' || heard.kind === 'ask') send('here');
  }

  target.addEventListener(COPY_EVENT, listener);
  send('here');

  return {
    token: key.replace('.', ''),
    get tookOver() {
      return tookOver;
    },
    isCurrent() {
      if (!retired) send('ask');
      return !retired;
    },
    onRetire(callback) {
      if (retired) callback();
      else onRetired.push(callback);
    },
  };
}
