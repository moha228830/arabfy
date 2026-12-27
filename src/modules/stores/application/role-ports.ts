// What the roles and the store's sign-in rule need from storage (spec 18.13), inside the store's own transaction.
import type { Scope } from '../../../kernel/actor.ts';
import type { Role } from '../domain/roles.ts';

export interface NewRole {
  readonly id: string;
  readonly name: string;
  readonly scopes: readonly Scope[];
  readonly at: Date;
}

export interface RoleStatements {
  /** The store's own roles, by name. */
  roles(): Promise<readonly Role[]>;
  insertRole(role: NewRole): Promise<void>;
  updateRole(role: NewRole): Promise<void>;
  deleteRole(id: string): Promise<void>;
  /** How many members hold the role, and how many open invitations at `now` name it. */
  roleUsage(id: string, now: Date): Promise<{ readonly members: number; readonly invites: number }>;
  /** Replaces the custom roles a member holds. */
  setMemberRoles(accountId: string, roleIds: readonly string[]): Promise<void>;
  /** The lock every change of who holds what takes, so a role cannot be deleted while it is being handed out. */
  lockStaff(): Promise<void>;
  requiresMfa(): Promise<boolean>;
  setRequiresMfa(required: boolean, at: Date): Promise<void>;
}

/** What the identity module tells the stores module about two-step sign-in (spec 18.13). */
export interface AccountMfaStatus {
  /** Those of these accounts that have it on. */
  enabledAmong(accountIds: readonly string[]): Promise<ReadonlySet<string>>;
}
