import type { StoreRole, StoreSummary } from '../domain/store.ts';
import type { StoreRecord } from './ports.ts';

export function toSummary(store: StoreRecord, role: StoreRole): StoreSummary {
  return {
    id: store.id,
    name: store.name,
    subdomain: store.subdomain,
    status: store.status,
    starred: store.starred,
    currency: store.currency,
    locale: store.locale,
    role,
    createdAt: store.createdAt,
  };
}
