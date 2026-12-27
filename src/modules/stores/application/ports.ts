// What the stores use cases need from the outside, declared here and
// implemented in infra/postgres-stores.ts, so the use cases know nothing of
// Postgres. Every instant comes from the injected clock and is passed in; the
// database never reads its own.
import type { Scope, StaffGroup } from '../../../kernel/actor.ts';
import type { NewEvent } from '../../../kernel/events/envelope.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { ClosedFrom, LifecycleCaller, StoreStatus } from '../domain/lifecycle.ts';
import type { MemberRole, StoreLocale } from '../domain/store.ts';
import type { RoleStatements } from './role-ports.ts';

export interface StoreRecord {
  readonly id: string;
  readonly name: string;
  readonly subdomain: string;
  readonly status: StoreStatus;
  readonly currency: CurrencyCode;
  readonly locale: StoreLocale;
  readonly starred: boolean;
  /** When the owner paused it, while it is paused: the store stays active and is shown to visitors as closed for now. */
  readonly pausedAt: Date | undefined;
  /** Who owns it; undefined for a row made outside createStore (the seeds of other modules' tests). */
  readonly ownerAccountId: string | undefined;
  readonly createdAt: Date;
  /** When the owner closed it; kept after the deletion. */
  readonly closedAt: Date | undefined;
  /** The state it was closed from, while it is closed (a reopening goes back there). */
  readonly closedFrom: ClosedFrom | undefined;
}

/** A store in an account's list, with what that account is in it. */
export interface StoreListing extends StoreRecord {
  readonly role: MemberRole;
  /** The staff groups the account holds in it (none for an owner). */
  readonly groups: readonly StaffGroup[];
  /** The scopes of the store's own roles the account holds (spec 18.13). */
  readonly roleScopes: readonly Scope[];
  readonly requiresMfa: boolean;
}

export interface MemberRecord {
  readonly accountId: string;
  readonly role: MemberRole;
  readonly groups: readonly StaffGroup[];
  readonly roleIds: readonly string[];
  readonly createdAt: Date;
}

/** What the owner may change in the profile the storefront shows; absent means unchanged, an empty text clears. */
export interface ProfilePatch {
  readonly nameAr?: string;
  readonly nameEn?: string;
  /** In the stored form `+<code><national>`, or empty to clear. */
  readonly whatsapp?: string;
  /** A picture of this store; refused (false) when it is not one. */
  readonly logoMediaId?: string;
}

/** The profile as stored, with the type of the logo's file (the address of a picture needs it). */
export interface ProfileRecord {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  readonly currency: CurrencyCode;
  readonly locales: readonly StoreLocale[];
  readonly primaryLocale: StoreLocale;
  readonly logo: { readonly mediaId: string; readonly contentType: string } | null;
}

/** Everything the general settings save, written together. */
export interface ProfileSave {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  readonly locales: readonly StoreLocale[];
  readonly primaryLocale: StoreLocale;
  /** A picture of this store's library, or null for none. */
  readonly logoMediaId: string | null;
}

export interface NewStore {
  readonly id: string;
  readonly name: string;
  readonly subdomain: string;
  readonly currency: CurrencyCode;
  readonly locale: StoreLocale;
  readonly ownerAccountId: string;
  readonly locationId: string;
  readonly locationName: string;
  readonly at: Date;
}

/** One line of the audit log: who, what, on what (spec 15.1, PLT-2). */
export interface AuditEntry {
  readonly id: string;
  /** The kind of whoever acted: an actor kind, a principal kind or `worker`. */
  readonly actorKind: string;
  readonly actorId: string | undefined;
  readonly action: string;
  readonly entityType: 'store' | 'member' | 'invite' | 'role';
  readonly entityId: string;
  readonly details: Readonly<Record<string, string>>;
  readonly at: Date;
}

/**
 * What the stores module needs to know about an account: only whether its
 * address is proved (spec 8: a store is not approved before). The composition
 * root fills it from the identity module; stores never read the accounts table.
 */
export interface AccountEmailStatus {
  emailConfirmed(accountId: string): Promise<boolean>;
}

/** What an account is in one store, read across stores, for the edge's resolver. */
export interface StoreAccess {
  readonly status: StoreStatus;
  readonly membership: { readonly role: MemberRole; readonly groups: readonly StaffGroup[]; readonly roleScopes: readonly Scope[] } | undefined;
  readonly requiresMfa: boolean;
}

/** The store's own rows, inside ONE database transaction opened for that store. */
export interface StoreTransaction {
  /** The store, its owner and its default location; refuses a name that is used or held. */
  createStore(store: NewStore): Promise<void>;
  /** The store this transaction was opened for. */
  store(): Promise<StoreRecord | undefined>;
  rename(name: string): Promise<void>;
  /** False when the logo named is not a picture of this store; nothing is written then. */
  updateProfile(patch: ProfilePatch): Promise<boolean>;
  profile(): Promise<ProfileRecord | undefined>;
  /** Writes the settings; false when the logo is not an image of this store's library. */
  saveProfile(save: ProfileSave, at: Date): Promise<boolean>;
  setStarred(starred: boolean): Promise<void>;
  /** Pauses or resumes the store; the database refuses a store that is not active, or already in that state. */
  setPaused(paused: boolean, at: Date): Promise<void>;
  changeSubdomain(subdomain: string, at: Date): Promise<void>;
  /** One move; the database judges it against the life cycle table. */
  move(to: StoreStatus, caller: LifecycleCaller, at: Date): Promise<void>;
  members(): Promise<readonly MemberRecord[]>;
  member(accountId: string): Promise<MemberRecord | undefined>;
  addStaff(accountId: string, groups: readonly StaffGroup[], at: Date): Promise<void>;
  setGroups(accountId: string, groups: readonly StaffGroup[]): Promise<void>;
  removeMember(accountId: string): Promise<void>;
  audit(entry: AuditEntry): Promise<void>;
  /** Appends an event to the outbox in THIS transaction: it commits or rolls back with the change it announces. */
  appendEvent(event: NewEvent): Promise<void>;
}

export interface StoreRepository {
  inStore<T>(storeId: string, fn: (tx: StoreTransaction & RoleStatements) => Promise<T>): Promise<T>;
  /** Every store an account belongs to, except deleted ones, starred first then newest. */
  listForAccount(accountId: string): Promise<readonly StoreListing[]>;
  /** The store's status and what the account is in it; undefined when there is no such store. */
  accessOf(accountId: string, storeId: string): Promise<StoreAccess | undefined>;
  /** The status of a store, for the storefront edge. */
  statusOf(storeId: string): Promise<StoreStatus | undefined>;
  /** Closed stores whose closing is at or before `cutoff`, oldest first. */
  closedUpTo(cutoff: Date): Promise<readonly string[]>;
}
