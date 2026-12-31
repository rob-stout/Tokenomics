/**
 * Popup color (Settings › Preferences › Color). Pure, like text-size.ts.
 *
 * Full Color is the popup as it has always looked, so it's the default and
 * leaves <html> untouched. Neutral uses the greys the Mac and Windows apps use
 * for Transparent; it isn't called that here because a browser popup can't be
 * see-through. Both palettes come from design-tokens/tokens.json.
 */

export const POPUP_COLORS = ['full', 'neutral'] as const;

export type PopupColor = (typeof POPUP_COLORS)[number];

export const DEFAULT_POPUP_COLOR: PopupColor = 'full';

export const POPUP_COLOR_LABELS: Record<PopupColor, string> = { full: 'Full Color', neutral: 'Neutral' };

/** A stored value, or Full Color for anything missing or unrecognised. */
export function parsePopupColor(raw: unknown): PopupColor {
  return raw === 'neutral' ? raw : DEFAULT_POPUP_COLOR;
}

/** Mirrors the setting onto <html data-color>, which colors.generated.css reads. */
export function applyPopupColor(root: HTMLElement, color: PopupColor): void {
  if (color === DEFAULT_POPUP_COLOR) delete root.dataset.color;
  else root.dataset.color = color;
}
