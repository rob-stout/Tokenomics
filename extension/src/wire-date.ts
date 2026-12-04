/**
 * Dates on the bridge wire: whole-second UTC ISO 8601 ("2026-12-04T10:00:00Z").
 *
 * Why whole seconds: the Mac decodes the bridge with Foundation's `.iso8601`
 * strategy, which on macOS 14 and 15 rejects fractional seconds, and one bad
 * date fails the WHOLE request. `toISOString()` always emits milliseconds, so
 * every value sent to the Mac goes through here. Emitting whole seconds also
 * keeps Mac app builds that are already shipped working.
 *
 * Why normalise provider dates too: JavaScript's Date accepts formats the Mac
 * rejects (date-only, no zone, RFC 1123, 6-digit fractions), so a reset date
 * passed through from a provider could otherwise sink every provider's reading.
 */

/** Whole-second UTC ISO 8601, or null when the value isn't a usable date. */
export function toWireDate(value: string | number | Date | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(Math.floor(ms / 1000) * 1000);
  // Years outside 0000-9999 serialise as "+012345-…", which no ISO 8601 parser on the Mac accepts.
  const year = date.getUTCFullYear();
  if (year < 0 || year > 9999) return null;
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Matches any time with a fractional-seconds part — must never appear on the wire. */
export const FRACTIONAL_SECONDS = /\d{2}:\d{2}:\d{2}[.,]\d+/;
