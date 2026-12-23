/**
 * Settings › AI Connections: show/hide, drag (or arrow-key) reordering, each
 * provider's status, Safari site access, and a page for the providers with
 * something to set. Reorder and visibility sync to the
 * Mac exactly as before (applyOrderChange / applyVisibilityToggle).
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import type { ProviderOrderSetting } from '../../bridge-types';
import { brandOf, dropIndex, effectiveOrder, groupByBrand, moveInOrder } from '../../provider-order';
import { macRequirement } from '../../requirements';
import { PROVIDER_META, type ProviderId } from '../../types';
import { applyOrderChange, hasProviderPage, pressStep, reorderAnnouncement, rowStatusLine, type RowPress } from '../options-logic';
import type { DiagnosticsById } from '../use-diagnostics';
import { useSiteAccess } from '../use-site-access';
import { isShown, useProviderVisibility } from '../use-visibility';
import { IconChevronRight } from './icons';
import { Switch } from './rows';

async function loadOrder(): Promise<ProviderOrderSetting | undefined> {
  const result = await browser.storage.local.get('providerOrder');
  const raw = result['providerOrder'];
  return raw && typeof raw === 'object' && Array.isArray((raw as ProviderOrderSetting).order)
    ? (raw as ProviderOrderSetting)
    : undefined;
}

async function saveOrder(setting: ProviderOrderSetting): Promise<void> {
  await browser.storage.local.set({ providerOrder: setting });
}

interface Props {
  onOpen: (id: ProviderId) => void;
  /** Each provider's facts for its status line (null while loading). */
  diagnostics: DiagnosticsById | null;
}

/**
 * The AI Connections list: every provider with its status, show/hide switch
 * and drag handle; ChatGPT, ElevenLabs and Leonardo also open a page.
 */
export function ProviderList({ onOpen, diagnostics }: Props) {
  const { access, allow } = useSiteAccess();
  const { visibility, loaded, toggle } = useProviderVisibility();
  const [orderSetting, setOrderSetting] = useState<ProviderOrderSetting | undefined>(undefined);
  const [dragId, setDragId] = useState<ProviderId | null>(null);
  // Live order while dragging, so the other rows slide out of the way under the pointer.
  const [preview, setPreview] = useState<ProviderId[] | null>(null);
  const [pointerY, setPointerY] = useState(0);
  // Polite screen-reader line after a keyboard move.
  const [announcement, setAnnouncement] = useState('');
  const grabOffset = useRef(0);
  // A press that hasn't moved far enough to be a drag yet.
  const pressed = useRef<(RowPress & { id: ProviderId }) | null>(null);
  // Set when a drag ends, so the click that follows it doesn't open the provider.
  const justDragged = useRef(false);
  // The handle a keyboard move came from; it keeps focus after the rows re-order.
  const keyboardMoved = useRef<ProviderId | null>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const lastTops = useRef(new Map<string, number>());
  const savedOrder = effectiveOrder(orderSetting?.order);
  const order = preview ?? savedOrder;

  useEffect(() => {
    void loadOrder().then(setOrderSetting);
    // The Mac app may reorder while this page is open.
    const handler = (changes: Record<string, browser.Storage.StorageChange>, area: string) => {
      if (area === 'local' && 'providerOrder' in changes) {
        setOrderSetting(changes['providerOrder']?.newValue as ProviderOrderSetting | undefined);
      }
    };
    browser.storage.onChanged.addListener(handler);
    return () => browser.storage.onChanged.removeListener(handler);
  }, []);

  const commitOrder = (moved: ProviderId[], movedId: ProviderId) => {
    // Same-brand rows travel together so the Mac's single brand tab matches.
    const next = groupByBrand(moved, movedId);
    // Optimistic so the row moves immediately; the stamped setting replaces it.
    setOrderSetting({ order: next, lastChangedAt: orderSetting?.lastChangedAt ?? '' });
    void applyOrderChange(next, orderSetting, saveOrder).then(setOrderSetting);
    return next;
  };

  const rows = () =>
    Array.from(groupRef.current?.querySelectorAll<HTMLElement>('[data-provider]') ?? []);

  // Drops a press or a drag without saving anything (button released where we
  // couldn't see it, capture lost, window left).
  const cancelDrag = () => {
    pressed.current = null;
    if (!dragId) return;
    justDragged.current = true;
    setDragId(null);
    setPreview(null);
  };

  useEffect(() => {
    window.addEventListener('blur', cancelDrag);
    return () => window.removeEventListener('blur', cancelDrag);
  });

  const pressRow = (e: PointerEvent, id: ProviderId) => {
    // A drag that ended off the row never got its click; don't let it eat this one.
    justDragged.current = false;
    // The switch and the handle's keyboard keep their own behaviour; the rest of
    // the row can be picked up.
    if (e.button !== 0 || (e.target as HTMLElement).closest('[role="switch"]')) return;
    pressed.current = { id, y: e.clientY, pointerId: e.pointerId };
  };

  const moveDrag = (e: PointerEvent) => {
    const press = pressed.current;
    if (press && !dragId) {
      const step = pressStep(press, e);
      if (step === 'cancel') pressed.current = null;
      if (step !== 'start') return;
      // Far enough with the button held: it's a drag. Capture on the list, not
      // the row: re-ordering moves row nodes, and moving the captured node makes
      // Chrome drop the capture, which used to cancel every drag at its first swap.
      const row = rows().find((r) => r.dataset.provider === press.id);
      if (!row || !groupRef.current) return;
      groupRef.current.setPointerCapture(press.pointerId);
      grabOffset.current = press.y - row.getBoundingClientRect().top;
      setPointerY(e.clientY);
      setDragId(press.id);
      setPreview([...savedOrder]);
      return;
    }
    if (!dragId || !preview || !groupRef.current) return;
    if (press && e.pointerId !== press.pointerId) return;
    if ((e.buttons & 1) === 0) {
      cancelDrag();
      return;
    }
    setPointerY(e.clientY);
    // Same midpoint rule as the popup tabs and the Mac popover: a row only moves once
    // the pointer passes its middle, so it can't flip back and forth under the cursor.
    // A company's rows (Codex CLI + ChatGPT, Gemini CLI + Gemini) move as one
    // block: the saved order always keeps them together for the Mac's brand tab.
    const block = brandBlock(preview, dragId);
    const top = groupRef.current.getBoundingClientRect().top;
    const others = rows().filter((r) => !block.includes(r.dataset.provider as ProviderId));
    // The other rows move in company units too: a row dragged past Gemini CLI +
    // Gemini (app) can't land between them, so the pair steps aside together.
    const units: HTMLElement[][] = [];
    for (const r of others) {
      const prevUnit = units[units.length - 1];
      const prevId = prevUnit?.[0]?.dataset.provider;
      if (prevUnit && prevId && brandOf(prevId) === brandOf(r.dataset.provider ?? '')) prevUnit.push(r);
      else units.push([r]);
    }
    const mids = units.map((u) => {
      const first = u[0] as HTMLElement;
      const last = u[u.length - 1] as HTMLElement;
      return top + (first.offsetTop + last.offsetTop + last.offsetHeight) / 2;
    });
    // A single row moves on the pointer; a block on its own middle, so a
    // two-row block doesn't sit over the rows it should be pushing aside.
    const inBlock = rows().filter((r) => block.includes(r.dataset.provider as ProviderId));
    const dragRow = inBlock.find((r) => r.dataset.provider === dragId);
    const first = inBlock[0];
    const last = inBlock[inBlock.length - 1];
    const probeY =
      block.length > 1 && dragRow && first && last
        ? e.clientY - grabOffset.current - (dragRow.offsetTop - first.offsetTop) + (last.offsetTop + last.offsetHeight - first.offsetTop) / 2
        : e.clientY;
    const passed = dropIndex(mids, probeY);
    const to = units.slice(0, passed).reduce((n, u) => n + u.length, 0);
    if (preview.indexOf(block[0] as ProviderId) === to) return;
    const next = preview.filter((p) => !block.includes(p));
    next.splice(to, 0, ...block);
    setPreview(next);
  };

  const endDrag = (e: PointerEvent) => {
    const press = pressed.current;
    if (press && e.pointerId !== press.pointerId) return;
    pressed.current = null;
    if (!dragId) return;
    const final = preview;
    const moved = dragId;
    justDragged.current = true;
    setDragId(null);
    setPreview(null);
    // Anchor on the block's first row so the block keeps the order it was dragged in.
    if (final && final.join() !== savedOrder.join()) commitOrder(final, brandBlock(final, moved)[0] ?? moved);
  };

  const clickRow = (e: MouseEvent, id: ProviderId) => {
    if (justDragged.current) {
      justDragged.current = false;
      return;
    }
    const target = e.target as HTMLElement;
    if (target.closest('[role="switch"], .order-handle, .row-action')) return;
    if (hasProviderPage(id)) onOpen(id);
  };

  const moveByKey = (e: KeyboardEvent, id: ProviderId, index: number) => {
    const delta = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!delta || (delta < 0 && index === 0) || (delta > 0 && index === order.length - 1)) return;
    e.preventDefault();
    const next = commitOrder(moveInOrder(order, id, delta), id);
    keyboardMoved.current = id;
    setAnnouncement(reorderAnnouncement(PROVIDER_META[id].displayName, next, id));
  };

  // The dragged row follows the pointer; the rest slide (FLIP) into their new slots.
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const top = group.getBoundingClientRect().top;
    const all = rows();
    const dragRow = all.find((r) => r.dataset.provider === dragId);
    // The dragged row follows the pointer, and its company's rows ride along by the same amount.
    const dragDelta = dragRow ? pointerY - grabOffset.current - (top + dragRow.offsetTop) : 0;
    const block = dragId ? brandBlock(order, dragId) : [];
    for (const row of all) {
      const id = row.dataset.provider ?? '';
      const prev = lastTops.current.get(id);
      lastTops.current.set(id, row.offsetTop);
      if (block.includes(id as ProviderId)) {
        row.style.transition = 'none';
        row.style.transform = `translateY(${dragDelta}px)`;
      } else if (prev !== undefined && prev !== row.offsetTop) {
        row.style.transition = 'none';
        row.style.transform = `translateY(${prev - row.offsetTop}px)`;
        void row.offsetHeight; // commit the start position before animating
        row.style.transition = '';
        row.style.transform = '';
      } else if (!dragId) {
        row.style.transform = '';
        row.style.transition = '';
      }
    }
    // Moving a row's DOM node can drop focus; put it back on the handle that moved.
    // Once, on the render that moved it (the move's own blur fires before this).
    const moved = keyboardMoved.current;
    if (moved) {
      keyboardMoved.current = null;
      const handle = group.querySelector<HTMLElement>(`[data-handle="${moved}"]`);
      if (handle && document.activeElement !== handle) handle.focus();
    }
  });

  const dragBlock = dragId ? brandBlock(order, dragId) : [];

  return (
    <>
      <div class="settings-card">
        <div
          class="provider-list"
          ref={groupRef}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={cancelDrag}
          onLostPointerCapture={cancelDrag}
        >
          {order.map((id, index) => {
            const meta = PROVIDER_META[id];
            const shown = isShown(visibility, id);
            const page = hasProviderPage(id);
            const rowAccess = access(id);
            const facts = diagnostics?.[id];
            const statusId = `status-${id}`;
            const text = (
              <>
                <span class={`toggle-row__icon toggle-row__icon--${id}`} aria-hidden="true" />
                <span class="toggle-row__body">
                  <span class="toggle-row__label">{meta.displayName}</span>
                  <span class="toggle-row__helper" id={statusId}>
                    {facts ? rowStatusLine(facts, rowAccess) : '\u00a0'}
                  </span>
                </span>
              </>
            );
            return (
              // A div, not a label: a label would forward body clicks to the first button inside it.
              <div
                key={id}
                data-provider={id}
                class={`toggle-row toggle-row--sortable${page ? ' toggle-row--page' : ''}${dragBlock.includes(id) ? ' toggle-row--dragging' : ''}${shown ? '' : ' toggle-row--hidden'}`}
                onPointerDown={(e) => pressRow(e, id)}
                onClick={(e) => clickRow(e, id)}
              >
                <button
                  type="button"
                  class="order-handle"
                  data-handle={id}
                  aria-label={`Reorder ${meta.displayName}. Use the up and down arrow keys.`}
                  onKeyDown={(e) => moveByKey(e, id, index)}
                >
                  ⠿
                </button>
                {page ? (
                  // Opens the provider's page. The row's own click handler does the
                  // opening, so a click anywhere on the row (and Enter or Space here) works.
                  <button
                    type="button"
                    class="provider-row__open"
                    data-nav={`provider:${id}`}
                    aria-label={`${meta.displayName} settings`}
                    aria-describedby={statusId}
                  >
                    {text}
                  </button>
                ) : (
                  <span class="provider-row__open">{text}</span>
                )}
                {facts?.readBy === 'mac-app' && !facts.hasReading && facts.macAppConnected === false
                  ? (macRequirement(id)?.links ?? []).map((link) => (
                      <a
                        key={link.href}
                        class="row-action"
                        href={link.href}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        {link.label}
                      </a>
                    ))
                  : null}
                {rowAccess === 'missing' ? (
                  <button
                    type="button"
                    class="row-action"
                    aria-label={`Allow access to ${meta.displayName} in Safari`}
                    onClick={() => allow(id)}
                  >
                    Allow
                  </button>
                ) : null}
                <Switch
                  checked={shown}
                  label={`${shown ? 'Hide' : 'Show'} ${meta.displayName}`}
                  describedBy={statusId}
                  disabled={!loaded}
                  onChange={(next) => toggle(id, next)}
                />
                <span class={`settings-row__trail${page ? '' : ' settings-row__trail--empty'}`} aria-hidden="true">
                  {page ? <IconChevronRight /> : null}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <p class="visually-hidden" aria-live="polite">
        {announcement}
      </p>
    </>
  );
}

/** The dragged row and its company's rows, in their current order. */
function brandBlock(order: readonly ProviderId[], id: ProviderId): ProviderId[] {
  return order.filter((p) => brandOf(p) === brandOf(id));
}
