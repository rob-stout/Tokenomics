/**
 * The settings page's building blocks, after the Mac settings: a small
 * uppercase section label over a card of rows, each row an icon, a label with
 * a short description, and a trailing value, chevron, link arrow or switch.
 * Every row keeps a 12px trailing slot (chevron, link arrow, or empty beside
 * a switch), so switches and values line up down the page.
 */

import type { ComponentChildren } from 'preact';
import { useId, useLayoutEffect, useRef } from 'preact/hooks';
import { IconChevronLeft, IconChevronRight, IconExternal } from './icons';

// ── Section ──────────────────────────────────────────────────────

interface SectionProps {
  id: string;
  label: string;
  /** Sits under the label, before the card (e.g. how reordering works). */
  description?: ComponentChildren;
  /** Sits under the card. */
  footer?: ComponentChildren;
  /** Content laid out on the page itself rather than in a card of rows. */
  plain?: boolean;
  children: ComponentChildren;
}

export function SettingsSection({ id, label, description, footer, plain = false, children }: SectionProps) {
  return (
    <section class="settings-section" aria-labelledby={id}>
      <h2 class="settings-section__label" id={id}>
        {label}
      </h2>
      {description ? <p class="settings-section__description">{description}</p> : null}
      {plain ? children : <div class="settings-card">{children}</div>}
      {footer ? <div class="settings-section__footer">{footer}</div> : null}
    </section>
  );
}

// ── Rows ─────────────────────────────────────────────────────────

interface RowTextProps {
  icon?: ComponentChildren;
  label: ComponentChildren;
  helper?: ComponentChildren;
}

function RowText({ icon, label, helper, helperId }: RowTextProps & { helperId?: string }) {
  return (
    <>
      {icon ? <span class="settings-row__icon">{icon}</span> : null}
      <span class="settings-row__body">
        <span class="settings-row__label">{label}</span>
        {helper ? (
          <span class="settings-row__helper" id={helperId}>
            {helper}
          </span>
        ) : null}
      </span>
    </>
  );
}

interface NavRowProps extends RowTextProps {
  /** Identifies the row so focus can come back to it from its detail. */
  navKey: string;
  value?: string;
  onOpen: () => void;
}

/** Opens a detail view on this page. */
export function NavRow({ navKey, value, onOpen, ...text }: NavRowProps) {
  return (
    <button type="button" class="settings-row settings-row--action" data-nav={navKey} onClick={onOpen}>
      <RowText {...text} />
      {value ? <span class="settings-row__value">{value}</span> : null}
      <span class="settings-row__trail">
        <IconChevronRight />
      </span>
    </button>
  );
}

interface LinkRowProps extends RowTextProps {
  href: string;
}

/** Opens a web page in a new tab. */
export function LinkRow({ href, ...text }: LinkRowProps) {
  return (
    <a class="settings-row settings-row--action" href={href} target="_blank" rel="noreferrer noopener">
      <RowText {...text} />
      <span class="settings-row__trail">
        <IconExternal />
        <span class="visually-hidden"> (opens in a new tab)</span>
      </span>
    </a>
  );
}

interface ToggleRowProps extends RowTextProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** The switch's accessible name. */
  switchLabel: string;
  disabled?: boolean;
}

export function ToggleRow({ checked, onChange, switchLabel, disabled = false, ...text }: ToggleRowProps) {
  const helperId = useId();
  return (
    // A label, so a click anywhere on the row flips the switch (its first button).
    <label class="settings-row settings-row--toggle">
      <RowText {...text} helperId={helperId} />
      <Switch
        checked={checked}
        label={switchLabel}
        describedBy={text.helper ? helperId : undefined}
        disabled={disabled}
        onChange={onChange}
      />
      <span class="settings-row__trail settings-row__trail--empty" aria-hidden="true" />
    </label>
  );
}

interface SwitchProps {
  checked: boolean;
  label: string;
  describedBy?: string;
  /** Not ready yet (e.g. settings still loading); shown and announced as unavailable. */
  disabled?: boolean;
  onChange: (next: boolean) => void;
}

export function Switch({ checked, label, describedBy, disabled = false, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      class={`toggle-switch${checked ? ' toggle-switch--on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span class="toggle-switch__thumb" />
    </button>
  );
}

/** A row that only shows something: a label and its value. */
export function InfoRow({ value, ...text }: RowTextProps & { value?: ComponentChildren }) {
  return (
    <div class="settings-row">
      <RowText {...text} />
      {value ? <span class="settings-row__value">{value}</span> : null}
      <span class="settings-row__trail settings-row__trail--empty" aria-hidden="true" />
    </div>
  );
}

// ── Detail view ──────────────────────────────────────────────────

interface DetailProps {
  title: string;
  /** Provider logo or similar, left of the title. */
  icon?: ComponentChildren;
  subtitle?: ComponentChildren;
  /** A status line under the subtitle. */
  meta?: ComponentChildren;
  /** Where Back goes (the parent page's title). */
  backLabel?: string;
  onBack: () => void;
  children: ComponentChildren;
}

/**
 * A drill-in page, like the Mac's nested settings: Back returns to the list
 * (Escape and the browser's Back too, handled by the page). Focus lands on
 * the title on open, so a screen reader announces where it is and Tab
 * continues from the top.
 */
export function DetailView({ title, icon, subtitle, meta, backLabel = 'Settings', onBack, children }: DetailProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div class="detail">
      <header class="options-page__header detail__header">
        <button type="button" class="back-button" aria-label={`Back to ${backLabel}`} onClick={onBack}>
          <IconChevronLeft />
          {backLabel}
        </button>
        <div class="detail__title-row">
          {icon}
          <h1 class="options-page__title detail__title" tabIndex={-1} ref={heading}>
            {title}
          </h1>
        </div>
        {subtitle ? <p class="detail__subtitle">{subtitle}</p> : null}
        {meta}
      </header>
      {children}
    </div>
  );
}
