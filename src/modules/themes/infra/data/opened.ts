import type { StorefrontData } from '../../domain/storefront-data.ts';

/** An open data source for one render; `close` releases everything it holds. */
export interface OpenedStorefront {
  readonly data: StorefrontData;
  close(): Promise<void>;
}
