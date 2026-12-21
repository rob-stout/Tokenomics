import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { PROVIDER_META, type ProviderId } from '../../types';
import { displayMenuFit } from '../popup-logic';
import { IconCheck, IconChevronDown, IconCircleCircle, IconPinFill } from './icons';

interface Props {
  visibleProviders: readonly ProviderId[];
  pinnedProvider: ProviderId | null;
  onSetSmart: () => void;
  onTogglePin: (provider: ProviderId) => void;
}

/** The footer's mode icons at the optical size of the refresh arrow and gear
    beside them (the pin keeps its proportion to the ring; the menu heading's
    pin stays small). */
const MODE_PIN_SIZE = 14;
const MODE_CHEVRON_SIZE = 7;

// ── Popup height while the menu is open ──────────────────────────

/**
 * Set on <html> while the popup shrinks back after the menu closes. The popup
 * is `min-height: 100vh`, and the browser sizes the window from the page's
 * height, so once grown the page would hold the window at the grown height.
 * This lifts that floor until the window has shrunk to fit the content.
 */
const SHRINKING_CLASS = 'display-mode-shrinking';
/** Wait this long after the last resize before restoring the floor (Safari may resize in steps). */
const SHRINK_SETTLE_MS = 150;
/**
 * Restore the floor anyway if the window never resizes (it may already fit,
 * or the browser sends no resize). Short: until then the footer can sit
 * above a window that hasn't shrunk yet.
 */
const SHRINK_FALLBACK_MS = 400;

let finishShrinking: (() => void) | null = null;

function shrinkPopupBack(): void {
  finishShrinking?.();
  const root = document.documentElement;
  let timer = setTimeout(finish, SHRINK_FALLBACK_MS);
  function onResize() {
    clearTimeout(timer);
    timer = setTimeout(finish, SHRINK_SETTLE_MS);
  }
  function finish() {
    clearTimeout(timer);
    window.removeEventListener('resize', onResize);
    root.classList.remove(SHRINKING_CLASS);
    if (finishShrinking === finish) finishShrinking = null;
  }
  root.classList.add(SHRINKING_CLASS);
  window.addEventListener('resize', onResize);
  finishShrinking = finish;
  // Already as short as the content (nothing to wait for): finish now.
  requestAnimationFrame(() => {
    if (finishShrinking === finish && window.innerHeight <= root.scrollHeight) finish();
  });
}

/** Scrolls the panel (only the panel, never the page) so the checked item shows. */
function revealCheckedItem(panel: HTMLElement): void {
  const item = panel.querySelector<HTMLElement>('[aria-checked="true"]');
  if (!item) return;
  const top = item.offsetTop;
  const bottom = top + item.offsetHeight;
  if (top < panel.scrollTop) {
    panel.scrollTop = top;
  } else if (bottom > panel.scrollTop + panel.clientHeight) {
    panel.scrollTop = bottom - panel.clientHeight;
  }
}

/**
 * While the menu is open: holds the popup tall enough for the whole menu (the
 * browser grows the window to match) and caps the menu to the room it has,
 * scrolling inside, for when the browser won't grow that far.
 */
function useMenuFit(
  open: boolean,
  containerRef: { current: HTMLElement | null },
  panelRef: { current: HTMLElement | null },
) {
  useLayoutEffect(() => {
    const anchor = containerRef.current;
    const panel = panelRef.current;
    if (!open || !anchor || !panel) return;
    finishShrinking?.();

    const body = document.body;
    const startHeight = window.innerHeight;
    // Measured once, before any cap: the menu's full height, borders included.
    const menuHeight = panel.scrollHeight + panel.offsetHeight - panel.clientHeight;

    const fit = (): number => {
      const { popupMinHeight, panelMaxHeight } = displayMenuFit({
        menuHeight,
        anchorTop: anchor.getBoundingClientRect().top,
        viewportHeight: window.innerHeight,
      });
      body.style.minHeight = `${popupMinHeight}px`;
      panel.style.maxHeight = `${panelMaxHeight}px`;
      return popupMinHeight;
    };

    const asksToGrow = fit() > startHeight;
    // Only on opening: a later re-fit must not undo the user's scrolling.
    revealCheckedItem(panel);
    // Re-fit as the window grows. `resize` alone isn't enough: a browser may
    // grow the popup without one, which would leave the menu capped to the
    // room it had before. A few frames' re-checks and a ResizeObserver on the
    // page catch that. Re-fitting is idempotent, so extra calls are harmless.
    const onResize = () => void fit();
    window.addEventListener('resize', onResize);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
    observer?.observe(document.documentElement);
    let frames = 0;
    let frame = requestAnimationFrame(function recheck() {
      fit();
      frames += 1;
      if (frames < 3) frame = requestAnimationFrame(recheck);
    });
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', onResize);
      body.style.minHeight = '';
      if (asksToGrow || window.innerHeight > startHeight) shrinkPopupBack();
    };
  }, [open]);
}

export function DisplayModeMenu({
  visibleProviders,
  pinnedProvider,
  onSetSmart,
  onTogglePin,
}: Props) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const isSmart = pinnedProvider === null;

  useEffect(() => {
    if (!open) return;
    const handleDocClick = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleDocClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleDocClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  useMenuFit(open, containerRef, panelRef);

  return (
    <div class="display-mode" ref={containerRef}>
      <button
        type="button"
        class="display-mode__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Toolbar display"
        onClick={() => setOpen((prev) => !prev)}
      >
        {isSmart ? <IconCircleCircle /> : <IconPinFill size={MODE_PIN_SIZE} />}
        <IconChevronDown size={MODE_CHEVRON_SIZE} />
      </button>

      {open ? (
        <div class="display-mode__panel" role="menu" ref={panelRef}>
          <div class="display-mode__heading">Toolbar Display</div>

          <button
            type="button"
            class="display-mode__item"
            role="menuitemradio"
            aria-checked={isSmart}
            onClick={() => {
              onSetSmart();
              setOpen(false);
            }}
          >
            <span class="display-mode__check">
              {isSmart ? <IconCheck size={10} /> : null}
            </span>
            <span class="display-mode__item-label">Smart (most urgent)</span>
          </button>

          <div class="display-mode__divider" />

          <div class="display-mode__heading display-mode__heading--sub">
            <IconPinFill size={10} />
            <span>Pin Tracker</span>
          </div>

          {visibleProviders.length === 0 ? (
            <div class="display-mode__empty">No connected providers yet</div>
          ) : (
            visibleProviders.map((provider) => {
              const isPinned = pinnedProvider === provider;
              return (
                <button
                  key={provider}
                  type="button"
                  class="display-mode__item"
                  role="menuitemradio"
                  aria-checked={isPinned}
                  onClick={() => {
                    onTogglePin(provider);
                    setOpen(false);
                  }}
                >
                  <span class="display-mode__check">
                    {isPinned ? <IconCheck size={10} /> : null}
                  </span>
                  <span class="display-mode__item-label">
                    {PROVIDER_META[provider].displayName}
                  </span>
                </button>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}
