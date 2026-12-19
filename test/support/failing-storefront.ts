// A data module whose source cannot be opened, as when the database is down.
import type { OpenedStorefront } from '../../src/modules/themes/infra/data/opened.ts';

export function openStorefrontData(): Promise<OpenedStorefront> {
  return Promise.reject(new Error('connection refused'));
}
