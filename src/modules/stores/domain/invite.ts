// A staff invitation (spec 3): the address it names, how long it lives, and the shapes the owner and the invited
// person see. Pure code: the token itself is made and hashed where randomness and hashing are (application).
import type { StaffGroup } from '../../../kernel/actor.ts';

/** An invitation is open for a week. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const INVITE_TOKEN_PREFIX = 'inv_';

// ASCII only, like the address of an account: the database keeps it lower case and compares it with its own lower().
const SHAPE = /^[!-~]+@[!-~]+\.[!-~]+$/u;

/** The address in its one spelling, or undefined when it cannot be an address. */
export function parseInviteEmail(raw: string): string | undefined {
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || email.split('@').length !== 2 || !SHAPE.test(email)) return undefined;
  return email;
}

/** An invitation the owner sees in the team list. */
export interface InviteView {
  readonly id: string;
  readonly email: string;
  readonly groups: readonly StaffGroup[];
  readonly roleIds: readonly string[];
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

/** What the person sees of an invitation before accepting it. */
export interface InvitePreview {
  readonly storeName: string;
  readonly email: string;
  readonly groups: readonly StaffGroup[];
  /** The names of the store's own roles offered with the invitation. */
  readonly roleNames: readonly string[];
  readonly expiresAt: Date;
}

export interface TeamMember {
  readonly accountId: string;
  readonly email: string | undefined;
  readonly role: 'owner' | 'staff';
  readonly groups: readonly StaffGroup[];
  readonly roleIds: readonly string[];
  /** Whether the account has two-step sign-in on (spec 18.13). */
  readonly mfa: boolean;
  readonly createdAt: Date;
}

export interface Team {
  readonly members: readonly TeamMember[];
  readonly invites: readonly InviteView[];
  /** Staff members plus open invitations: what the plan's limit is counted against. */
  readonly used: number;
  /** The plan's staff limit; null is unlimited. */
  readonly limit: number | null;
  /** The store's own roles, to choose from (spec 18.13). */
  readonly roles: readonly { readonly id: string; readonly name: string }[];
  readonly requireMfa: boolean;
}

export interface InviteCreated extends InviteView {
  /** The address that opens the acceptance page; shown once, because only the hash of the token is kept. */
  readonly link: string;
  /** False when the mail service refused: the invitation stands and the owner can copy the link. */
  readonly mailed: boolean;
}
