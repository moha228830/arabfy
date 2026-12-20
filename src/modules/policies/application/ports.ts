// What the policy use cases need from outside: one store's rows and its profile,
// and the directory that says which store a host is. Postgres implements them in
// infra/; a test can replace each.
import type { PolicyProfile, StorePolicyKind } from '../domain/store-policies.ts';

export interface PolicyRecord {
  readonly kind: StorePolicyKind;
  readonly bodyAr: string;
  readonly bodyEn: string;
  readonly updatedAt: Date;
}

export interface PoliciesTransaction {
  policies(): Promise<readonly PolicyRecord[]>;
  policy(kind: StorePolicyKind): Promise<PolicyRecord | undefined>;
  save(kind: StorePolicyKind, bodyAr: string, bodyEn: string, at: Date, by: string | undefined): Promise<void>;
  /** The store's profile; undefined for a store that has none yet. */
  profile(): Promise<PolicyProfile | undefined>;
}

export interface PoliciesRepository {
  /** Runs `work` in one transaction scoped to one store (row level security on). */
  inStore<T>(storeId: string, work: (tx: PoliciesTransaction) => Promise<T>): Promise<T>;
}

export interface StoreDirectory {
  resolve(subdomain: string): Promise<{ readonly id: string; readonly status: string } | undefined>;
}
