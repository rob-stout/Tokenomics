/**
 * ISOLATED-world half of "read now" for a MAIN-world page reader (Gemini).
 *
 * The background can message the ISOLATED script, but only the MAIN-world
 * script has the page's session tokens. So the ISOLATED side posts READ_NOW
 * (with an id) through the window, the MAIN side runs its usual gated read
 * and posts READ_DONE with the same id. The usage itself still travels the
 * existing GEMINI_USAGE route, posted before READ_DONE.
 *
 * No browser APIs here (the caller passes the consent check), so it can be
 * tested with a fake window.
 */

/** The parts of `window` this uses. */
export interface MessageWindow {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  postMessage(message: unknown, targetOrigin: string): void;
}

/** The READ_DONE id from a window message for `tag`, or null. */
export function readDoneId(data: unknown, tag: string): string | null {
  const d = data as { tag?: unknown; kind?: unknown; id?: unknown } | null | undefined;
  if (!d || d.tag !== tag || d.kind !== 'READ_DONE') return null;
  return typeof d.id === 'string' ? d.id : null;
}

/** The READ_NOW id from a window message for `tag`, or null. */
export function readNowId(data: unknown, tag: string): string | null {
  const d = data as { tag?: unknown; kind?: unknown; id?: unknown } | null | undefined;
  if (!d || d.tag !== tag || d.kind !== 'READ_NOW') return null;
  return typeof d.id === 'string' ? d.id : null;
}

/**
 * Asks the MAIN-world script to read now. Resolves true once it says it is
 * done, false without asking when consent is missing, and false after
 * `timeoutMs` if it never answers (no MAIN script in this page, e.g. a tab
 * loaded before the extension was turned on). Never rejects.
 */
export async function readThroughMainWorld(
  win: MessageWindow,
  tag: string,
  hasConsent: () => Promise<boolean>,
  timeoutMs: number,
): Promise<boolean> {
  if (!(await hasConsent().catch(() => false))) return false;
  const id = crypto.randomUUID();
  return new Promise<boolean>((resolve) => {
    const finish = (answered: boolean) => {
      clearTimeout(timer);
      win.removeEventListener('message', onMessage);
      resolve(answered);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source === win && readDoneId(event.data, tag) === id) finish(true);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    win.addEventListener('message', onMessage);
    win.postMessage({ tag, kind: 'READ_NOW', id }, '*');
  });
}
