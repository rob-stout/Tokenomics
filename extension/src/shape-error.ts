/**
 * A 200 response that doesn't carry the fields a reading needs (renamed field,
 * empty object, JSON error body). Readers throw it instead of mapping the
 * missing numbers to 0, so the poller treats it like any failed read — the
 * previous reading stays with its old capture time — and never shows or
 * bridges a confident "0% used".
 */
export class ShapeError extends Error {
  constructor(provider: string, detail: string) {
    super(`${provider}: unexpected response shape (${detail})`);
    this.name = 'ShapeError';
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
