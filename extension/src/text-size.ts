/**
 * Popup text size (Settings › Preferences › Text size). Pure, so the popup,
 * the options page and node tests share it without the polyfill.
 *
 * The Mac's ladder (Compact, Medium, Large), with Compact the default: the
 * popup as it has always looked. The popup scales its type by `--text-scale`
 * and its width by `--popup-width`, both set from <html data-text-size> in
 * popup.css; Compact sets neither, so it renders exactly as before the
 * setting existed. Local to this browser profile: the Mac sync schema has no
 * text-size field.
 */

export const TEXT_SIZES = ['compact', 'medium', 'large'] as const;

export type TextSize = (typeof TEXT_SIZES)[number];

export const DEFAULT_TEXT_SIZE: TextSize = 'compact';

export const TEXT_SIZE_LABELS: Record<TextSize, string> = {
  compact: 'Compact',
  medium: 'Medium',
  large: 'Large',
};

/** The type scale for each size (popup.css holds the same numbers). */
export const TEXT_SCALE: Record<TextSize, number> = {
  compact: 1,
  medium: 1.15,
  large: 1.3,
};

/**
 * A stored value, or Compact for anything missing or unrecognised
 * (including 'default', which pre-release builds stored).
 */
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
