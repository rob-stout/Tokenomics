/**
 * Popup text size (Settings › Preferences › Text size). Pure, so the popup,
 * the options page and node tests share it without the polyfill.
 *
 * The popup scales its type by `--text-scale` and its width by
 * `--popup-width`, both set from <html data-text-size> in popup.css. Default
 * is 1 and today's 400px, so it renders exactly as before the setting existed.
 * Local to this browser profile: the Mac sync schema has no text-size field.
 */

export const TEXT_SIZES = ['compact', 'default', 'large'] as const;

export type TextSize = (typeof TEXT_SIZES)[number];

export const DEFAULT_TEXT_SIZE: TextSize = 'default';

export const TEXT_SIZE_LABELS: Record<TextSize, string> = {
  compact: 'Compact',
  default: 'Default',
  large: 'Large',
};

/** A stored value, or the default for anything missing or unrecognised. */
export function parseTextSize(raw: unknown): TextSize {
  return typeof raw === 'string' && (TEXT_SIZES as readonly string[]).includes(raw)
    ? (raw as TextSize)
    : DEFAULT_TEXT_SIZE;
}

/** Mirrors the setting onto <html data-text-size>, which popup.css reads. */
export function applyTextSize(root: HTMLElement, size: TextSize): void {
  if (size === DEFAULT_TEXT_SIZE) delete root.dataset.textSize;
  else root.dataset.textSize = size;
}
