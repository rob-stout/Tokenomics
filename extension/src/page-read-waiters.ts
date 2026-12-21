/**
 * The background's one set of pending "read now" asks (page-readers.ts),
 * shared by Refresh and the self-test so a PAGE_READ_DONE settles either.
 */

import { createPageReadWaiters } from './page-readers';

export const pageReadWaiters = createPageReadWaiters();
