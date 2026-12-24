/**
 * Settings › AI Connections: "In your popup" (shown services in tab order,
 * drag or arrow keys to reorder) and "More services" (off ones, grouped by
 * kind). With Group by company on, a company's two pools are one row, as in
 * the popup (connections-layout.ts). Every row opens a page. Reorder and
 * visibility sync to the Mac exactly as before (applyOrderChange /
 * applyVisibilityToggle).
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import type { ProviderOrderSetting } from '../../bridge-types';
import { brandOf, dropIndex, effectiveOrder, groupByBrand, moveInOrder } from '../../provider-order';
import { getGroupByCompany } from '../../storage';
import { PROVIDER_META, type ProviderId } from '../../types';
import {
  companyStatus,
  itemIds,
  layoutConnections,
  orderFromItems,
  poolStatus,
  rowFix,
  type CompanyKey,
  type ConnItem,
} from '../connections-layout';
import { applyOrderChange, pressStep, reorderAnnouncement, rowStatusLine, type RowPress } from '../options-logic';
import type { DiagnosticsById } from '../use-diagnostics';
import type { ProviderDiagnostics } from '../../diagnostics-report';
import { useSiteAccess } from '../use-site-access';
import { isShown, useProviderVisibility } from '../use-visibility';
import { IconChevronRight } from './icons';
import { RowFixButton } from './RowFixButton';
import { Switch } from './rows';
import { SourceStatus } from './SourceStatus';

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

/** Group by company, kept current while the page is open (it's set on the home page). */
export function useGroupByCompany(): boolean {
  const [grouped, setGrouped] = useState(true);
  useEffect(() => {
    void getGroupByCompany().then(setGrouped);
    const handler = (changes: Record<string, browser.Storage.StorageChange>, area: string) => {
      if (area === 'local' && 'groupByCompany' in changes) setGrouped(changes['groupByCompany']?.newValue !== false);
    };
    browser.storage.onChanged.addListener(handler);
    return () => browser.storage.onChanged.removeListener(handler);
  }, []);
  return grouped;
}

interface Props {
  onOpenProvider: (id: ProviderId) => void;
  onOpenCompany: (key: CompanyKey) => void;
  /** Each provider's facts for its status line (null while loading). */
  diagnostics: DiagnosticsById | null;
}

export function ProviderList({ onOpenProvider, onOpenCompany, diagnostics }: Props) {
  const { access, allow } = useSiteAccess();
  const { visibility, loaded, toggle } = useProviderVisibility();
  const grouped = useGroupByCompany();
  const [orderSetting, setOrderSetting] = useState<ProviderOrderSetting | undefined>(undefined);
  const [dragKey, setDragKey] = useState<string | null>(null);
  // Live item order while dragging, so the other rows slide out of the way under the pointer.
  const [preview, setPreview] = useState<ConnItem[] | null>(null);
  const [pointerY, setPointerY] = useState(0);
  // Polite screen-reader line after a keyboard move.
  const [announcement, setAnnouncement] = useState('');
  const grabOffset = useRef(0);
  // A press that hasn't moved far enough to be a drag yet.
  const pressed = useRef<(RowPress & { key: string }) | null>(null);
  // Set when a drag ends, so the click that follows it doesn't open the row's page.
  const justDragged = useRef(false);
  // The handle a keyboard move came from; it keeps focus after the rows re-order.
  const keyboardMoved = useRef<string | null>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const lastTops = useRef(new Map<string, number>());

  const savedOrder = effectiveOrder(orderSetting?.order);
  const shown = (id: ProviderId) => isShown(visibility, id);
  const layout = layoutConnections(savedOrder, shown, grouped);
  const items = preview ?? layout.inPopup;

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

  /** Saves the shown items' new order; off services keep their slots. */
  const commitItems = (next: ConnItem[], movedKey: string) => {
    const movedIds = itemIds(next.find((i) => i.key === movedKey) ?? (next[0] as ConnItem));
    // The moved row's first pool in the current order leads its brand block, so a pair keeps its order.
    const anchor = [...movedIds].sort((a, b) => savedOrder.indexOf(a) - savedOrder.indexOf(b))[0];
    // Same-brand pools travel together so the Mac's single brand tab matches.
    const full = groupByBrand(orderFromItems(next, savedOrder), anchor);
    // Optimistic so the row moves immediately; the stamped setting replaces it.
    setOrderSetting({ order: full, lastChangedAt: orderSetting?.lastChangedAt ?? '' });
    void applyOrderChange(full, orderSetting, saveOrder).then(setOrderSetting);
  };

  const rows = () => Array.from(groupRef.current?.querySelectorAll<HTMLElement>('[data-item]') ?? []);

  // Drops a press or a drag without saving anything (button released where we
  // couldn't see it, capture lost, window left).
  const cancelDrag = () => {
    pressed.current = null;
    if (!dragKey) return;
    justDragged.current = true;
    setDragKey(null);
    setPreview(null);
  };

  useEffect(() => {
    window.addEventListener('blur', cancelDrag);
    return () => window.removeEventListener('blur', cancelDrag);
  });

  const pressRow = (e: PointerEvent, key: string) => {
    // A drag that ended off the row never got its click; don't let it eat this one.
    justDragged.current = false;
    // The switch and the row's buttons keep their own behaviour; the rest of the row can be picked up.
    if (e.button !== 0 || (e.target as HTMLElement).closest('[role="switch"], .row-action')) return;
    pressed.current = { key, y: e.clientY, pointerId: e.pointerId };
  };

  /** The dragged item and its brand's other rows (grouping off: a company's two pools). */
  const blockOf = (list: readonly ConnItem[], key: string): ConnItem[] => {
    const item = list.find((i) => i.key === key);
    if (!item) return [];
    const brand = brandOf(itemIds(item)[0] ?? key);
    return list.filter((i) => brandOf(itemIds(i)[0] ?? i.key) === brand);
  };

  const moveDrag = (e: PointerEvent) => {
    const press = pressed.current;
    if (press && !dragKey) {
      const step = pressStep(press, e);
      if (step === 'cancel') pressed.current = null;
      if (step !== 'start') return;
      // Far enough with the button held: it's a drag. Capture on the list, not
      // the row: re-ordering moves row nodes, and moving the captured node makes
      // Chrome drop the capture, which used to cancel every drag at its first swap.
      const row = rows().find((r) => r.dataset.item === press.key);
      if (!row || !groupRef.current) return;
      groupRef.current.setPointerCapture(press.pointerId);
      grabOffset.current = press.y - row.getBoundingClientRect().top;
      setPointerY(e.clientY);
      setDragKey(press.key);
      setPreview([...layout.inPopup]);
      return;
    }
    if (!dragKey || !preview || !groupRef.current) return;
    if (press && e.pointerId !== press.pointerId) return;
    if ((e.buttons & 1) === 0) {
      cancelDrag();
      return;
    }
    setPointerY(e.clientY);
    const block = blockOf(preview, dragKey).map((i) => i.key);
    const top = groupRef.current.getBoundingClientRect().top;
    const others = rows().filter((r) => !block.includes(r.dataset.item ?? ''));
    // The other rows move in brand units too: a row dragged past a company's two
    // pools (grouping off) can't land between them, so the pair steps aside together.
    const brandOfRow = (r: HTMLElement) => {
      const item = preview.find((i) => i.key === r.dataset.item);
      return item ? brandOf(itemIds(item)[0] ?? item.key) : '';
    };
    const units: HTMLElement[][] = [];
    for (const r of others) {
      const prevUnit = units[units.length - 1];
      if (prevUnit && prevUnit[0] && brandOfRow(prevUnit[0]) === brandOfRow(r)) prevUnit.push(r);
      else units.push([r]);
    }
    const mids = units.map((u) => {
      const first = u[0] as HTMLElement;
      const last = u[u.length - 1] as HTMLElement;
      return top + (first.offsetTop + last.offsetTop + last.offsetHeight) / 2;
    });
    // A single row moves on the pointer; a block on its own middle.
    const inBlock = rows().filter((r) => block.includes(r.dataset.item ?? ''));
    const dragRow = inBlock.find((r) => r.dataset.item === dragKey);
    const first = inBlock[0];
    const last = inBlock[inBlock.length - 1];
    const probeY =
      block.length > 1 && dragRow && first && last
        ? e.clientY - grabOffset.current - (dragRow.offsetTop - first.offsetTop) + (last.offsetTop + last.offsetHeight - first.offsetTop) / 2
        : e.clientY;
    const passed = dropIndex(mids, probeY);
    const to = units.slice(0, passed).reduce((n, u) => n + u.length, 0);
    const blockItems = preview.filter((i) => block.includes(i.key));
    if (preview.findIndex((i) => i.key === block[0]) === to) return;
    const next = preview.filter((i) => !block.includes(i.key));
    next.splice(to, 0, ...blockItems);
    setPreview(next);
  };

  const endDrag = (e: PointerEvent) => {
    const press = pressed.current;
    if (press && e.pointerId !== press.pointerId) return;
    pressed.current = null;
    if (!dragKey) return;
    const final = preview;
    const moved = dragKey;
    justDragged.current = true;
    setDragKey(null);
    setPreview(null);
    if (final && final.map((i) => i.key).join() !== layout.inPopup.map((i) => i.key).join()) commitItems(final, moved);
  };

  const rowFixFor = (id: ProviderId, facts: ProviderDiagnostics | undefined) =>
    facts ? rowFix(facts, access(id)) : access(id) === 'missing' ? ({ kind: 'allow' } as const) : null;

  const openItem = (item: ConnItem) => (item.kind === 'company' ? onOpenCompany(item.company.key) : onOpenProvider(item.id));

  const clickRow = (e: MouseEvent, item: ConnItem) => {
    if (justDragged.current) {
      justDragged.current = false;
      return;
    }
    if ((e.target as HTMLElement).closest('[role="switch"], .order-handle, .row-action')) return;
    openItem(item);
  };

  const moveByKey = (e: KeyboardEvent, item: ConnItem, index: number) => {
    const delta = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!delta || (delta < 0 && index === 0) || (delta > 0 && index === items.length - 1)) return;
    e.preventDefault();
    const keys = moveInOrder(items.map((i) => i.key) as ProviderId[], item.key as ProviderId, delta) as string[];
    const next = keys.map((k) => items.find((i) => i.key === k) as ConnItem);
    commitItems(next, item.key);
    keyboardMoved.current = item.key;
    setAnnouncement(reorderAnnouncement(itemTitle(item), next.map((i) => i.key) as ProviderId[], item.key as ProviderId));
  };

  // The dragged row follows the pointer; the rest slide (FLIP) into their new slots.
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const top = group.getBoundingClientRect().top;
    const all = rows();
    const dragRow = all.find((r) => r.dataset.item === dragKey);
    // The dragged row follows the pointer, and its brand's other rows ride along by the same amount.
    const dragDelta = dragRow ? pointerY - grabOffset.current - (top + dragRow.offsetTop) : 0;
    const block = dragKey ? blockOf(items, dragKey).map((i) => i.key) : [];
    for (const row of all) {
      const key = row.dataset.item ?? '';
      const prev = lastTops.current.get(key);
      lastTops.current.set(key, row.offsetTop);
      if (block.includes(key)) {
        row.style.transition = 'none';
        row.style.transform = `translateY(${dragDelta}px)`;
      } else if (prev !== undefined && prev !== row.offsetTop) {
        row.style.transition = 'none';
        row.style.transform = `translateY(${prev - row.offsetTop}px)`;
        void row.offsetHeight; // commit the start position before animating
        row.style.transition = '';
        row.style.transform = '';
      } else if (!dragKey) {
        row.style.transform = '';
        row.style.transition = '';
      }
    }
    // Moving a row's DOM node can drop focus; put it back on the handle that moved.
    const moved = keyboardMoved.current;
    if (moved) {
      keyboardMoved.current = null;
      const handle = group.querySelector<HTMLElement>(`[data-handle="${moved}"]`);
      if (handle && document.activeElement !== handle) handle.focus();
    }
  });

  const dragBlock = dragKey ? blockOf(items, dragKey).map((i) => i.key) : [];

  const itemTitle = (item: ConnItem) => (item.kind === 'company' ? item.company.title : PROVIDER_META[item.id].displayName);

  const statusFor = (item: ConnItem) => {
    if (!diagnostics) return null;
    if (item.kind === 'company') return companyStatus(item.company, diagnostics, shown);
    const facts = diagnostics[item.id];
    return facts ? poolStatus(facts, rowStatusLine(facts, access(item.id))) : null;
  };

  const toggleItem = (item: ConnItem, next: boolean) => {
    for (const id of itemIds(item)) if (isShown(visibility, id) !== next) toggle(id, next);
  };

  /** One row. `sortable` rows (In your popup) have a drag handle and move. */
  const row = (item: ConnItem, index: number, sortable: boolean) => {
    const title = itemTitle(item);
    const status = statusFor(item);
    const statusId = `status-${item.key}`;
    const on = itemIds(item).some(shown);
    const iconId = item.kind === 'company' ? item.company.icon : item.id;
    const facts = item.kind === 'pool' ? diagnostics?.[item.id] : undefined;
    const fix = item.kind === 'pool' ? rowFixFor(item.id, facts) : null;
    return (
      // A div, not a label: a label would forward body clicks to the first button inside it.
      <div
        key={item.key}
        data-item={item.key}
        class={`toggle-row toggle-row--page${sortable ? ' toggle-row--sortable' : ' toggle-row--off'}${dragBlock.includes(item.key) ? ' toggle-row--dragging' : ''}`}
        onPointerDown={sortable ? (e) => pressRow(e, item.key) : undefined}
        onClick={(e) => clickRow(e, item)}
      >
        {sortable ? (
          <button
            type="button"
            class="order-handle"
            data-handle={item.key}
            aria-label={`Reorder ${title}. Use the up and down arrow keys.`}
            onKeyDown={(e) => moveByKey(e, item, index)}
          >
            ⠿
          </button>
        ) : null}
        {/* Opens the row's page. The row's own click handler does the opening,
            so a click anywhere on the row (and Enter or Space here) works. */}
        <button
          type="button"
          class="provider-row__open"
          data-nav={item.kind === 'company' ? `company:${item.key}` : `provider:${item.key}`}
          aria-label={`${title} settings`}
          aria-describedby={statusId}
        >
          <span class={`toggle-row__icon toggle-row__icon--${iconId}`} aria-hidden="true" />
          <span class="toggle-row__body">
            <span class="toggle-row__label">{title}</span>
            {status ? <SourceStatus status={status} id={statusId} /> : <span class="toggle-row__helper" id={statusId}>{'\u00a0'}</span>}
          </span>
        </button>
        {fix ? (
          <RowFixButton fix={fix} name={title} onAllow={() => item.kind === 'pool' && allow(item.id)} />
        ) : (
          <Switch
            checked={on}
            label={`${on ? 'Hide' : 'Show'} ${title}`}
            describedBy={statusId}
            disabled={!loaded}
            onChange={(next) => toggleItem(item, next)}
          />
        )}
        <span class="settings-row__trail" aria-hidden="true">
          <IconChevronRight />
        </span>
      </div>
    );
  };

  return (
    <>
      <h2 class="connections-heading">In your popup</h2>
      {items.length > 0 ? (
        <div class="settings-card">
          <div
            class="provider-list"
            ref={groupRef}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={cancelDrag}
            onLostPointerCapture={cancelDrag}
          >
            {items.map((item, index) => row(item, index, true))}
          </div>
        </div>
      ) : (
        <p class="connections-empty">Nothing yet. Turn a service on below.</p>
      )}
      <p class="visually-hidden" aria-live="polite">
        {announcement}
      </p>

      {layout.more.length > 0 ? (
        <>
          <h2 class="connections-heading connections-heading--more">More services</h2>
          {layout.more.map((kind) => (
            <section key={kind.label} class="connections-kind" aria-label={kind.label}>
              <h3 class="connections-kind__label">{kind.label}</h3>
              <div class="settings-card">
                <div class="provider-list">{kind.items.map((item, index) => row(item, index, false))}</div>
              </div>
            </section>
          ))}
        </>
      ) : null}
    </>
  );
}
