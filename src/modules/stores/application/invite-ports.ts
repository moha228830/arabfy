// What the staff invitations need from the outside (spec 3), declared here and implemented in infra/postgres-invites.ts
// and by the composition root (the directory of addresses and the mailer).
import type { StaffGroup } from '../../../kernel/actor.ts';
import type { StoreTransaction } from './ports.ts';
import type { RoleStatements } from './role-ports.ts';

export interface InviteRow {
  readonly id: string;
  readonly email: string;
  readonly groups: readonly StaffGroup[];
  readonly roleIds: readonly string[];
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly acceptedAt: Date | undefined;
  readonly revokedAt: Date | undefined;
}

export interface NewInvite {
  readonly id: string;
  readonly email: string;
  readonly groups: readonly StaffGroup[];
  readonly roleIds: readonly string[];
  readonly tokenHash: string;
  readonly invitedBy: string;
  readonly at: Date;
  readonly expiresAt: Date;
}

/** The store's own rows, plus its invitations, inside ONE database transaction opened for that store. */
export interface InviteTransaction
  extends Pick<StoreTransaction, 'store' | 'members' | 'member' | 'addStaff' | 'audit'>,
    Pick<RoleStatements, 'roles' | 'setMemberRoles' | 'lockStaff' | 'requiresMfa' | 'setRequiresMfa'> {
  /** The plan's staff limit for this store; null is unlimited. */
  staffLimit(): Promise<number | null>;
  /** Open invitations (not spent, not revoked, not expired at `now`), oldest first. */
  openInvites(now: Date): Promise<readonly InviteRow[]>;
  insertInvite(invite: NewInvite): Promise<void>;
  inviteById(id: string): Promise<InviteRow | undefined>;
  inviteByHash(tokenHash: string): Promise<InviteRow | undefined>;
  /** Revokes an open invitation; false when it was not open. */
  revokeInvite(id: string, at: Date): Promise<boolean>;
  /** Spends an open invitation; false when it was not open (spent, revoked or expired), so it is single use. */
  spendInvite(id: string, by: string, at: Date): Promise<boolean>;
}

export interface InviteRepository {
  inStore<T>(storeId: string, fn: (tx: InviteTransaction) => Promise<T>): Promise<T>;
  /** The store an invitation belongs to, found by the hash of its token; undefined when no invitation has it. */
  storeOfToken(tokenHash: string): Promise<string | undefined>;
}

/** The addresses of accounts: the composition root fills it from the identity module. */
export interface AccountDirectory {
  emailsOf(accountIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export interface InviteMail {
  readonly to: string;
  readonly storeName: string;
  readonly groups: readonly StaffGroup[];
  /** The address of the acceptance page, token included. */
  readonly link: string;
  readonly expiresAt: Date;
}

/** Sends the invitation mail or throws. A failure never undoes the invitation. */
export interface InviteMailer {
  send(mail: InviteMail): Promise<void>;
}

/** Where an invitation's link points: the panel's acceptance page. */
export interface InviteLinks {
  accept(token: string): string;
}
