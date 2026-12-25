import type { Scope } from '../../../kernel/actor.ts';
import type { StoreRole, StoreSummary } from '../domain/store.ts';
import type { StoreRecord } from './ports.ts';

export function toSummary(store: StoreRecord, role: StoreRole, scopes: Iterable<Scope>): StoreSummary {
  return {
    id: store.id,
    name: store.name,
    subdomain: store.subdomain,
    status: store.status,
    starred: store.starred,
    paused: store.pausedAt !== undefined,
    currency: store.currency,
    locale: store.locale,
    role,
    scopes: [...scopes].toSorted((a, b) => a.localeCompare(b)),
    createdAt: store.createdAt,
  };
}
