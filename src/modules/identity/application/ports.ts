// What the identity use cases need from the outside. Declared here, implemented
// in infra, so the use cases know nothing of Postgres, argon2 or SMTP.
//
// Time: every instant a use case writes or compares comes from its injected
// clock and is passed in. The store never calls now().
import type { LiveRecoveryCode, MfaTx } from './mfa-ports.ts';
import type { AttemptState } from '../domain/attempts.ts';
import type { SignupMode } from '../domain/rules.ts';

export interface AccountRecord {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly emailConfirmedAt: Date | undefined;
  readonly isPlatformAdmin: boolean;
  readonly createdAt: Date;
}

export interface NewAccount {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly createdAt: Date;
}

export interface NewSession {
  readonly id: string;
  readonly accountId: string;
  readonly tokenHash: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

/** A live session and the account behind it. */
export interface LiveSession {
  readonly sessionId: string;
  readonly accountId: string;
  readonly isPlatformAdmin: boolean;
}

export type { LiveRecoveryCode };

export interface NewConfirmation {
  readonly id: string;
  readonly accountId: string;
  readonly codeHash: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface PendingConfirmation {
  readonly id: string;
  readonly codeHash: string;
  readonly attempts: number;
}

export type AttemptKind = 'ip' | 'account';

export interface NewStreamTicket {
  readonly id: string;
  readonly sessionId: string;
  readonly ticketHash: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

/** Everything one identity transaction may do. Each method is one statement. */
export interface IdentityTx {
  // accounts
  accountByEmail(email: string): Promise<AccountRecord | undefined>;
  accountById(id: string): Promise<AccountRecord | undefined>;
  /** Locks the account row until the transaction ends, so two changes to one account take turns. */
  lockAccount(id: string): Promise<AccountRecord | undefined>;
  /** False when the address is already taken; nothing is written then. */
  insertAccount(account: NewAccount): Promise<boolean>;
  setPassword(accountId: string, passwordHash: string, now: Date): Promise<void>;
  markEmailConfirmed(accountId: string, now: Date): Promise<void>;

  // sessions
  insertSession(session: NewSession): Promise<void>;
  /** Marks the token's session used and moves its idle expiry to `expiresAt`; undefined when it is unknown, revoked or expired. */
  touchSession(tokenHash: string, now: Date, expiresAt: Date): Promise<LiveSession | undefined>;
  revokeSession(tokenHash: string, now: Date): Promise<void>;
  /** Revokes every live session of the account except `exceptSessionId`. */
  revokeSessionsOf(accountId: string, now: Date, exceptSessionId?: string): Promise<void>;

  // recovery codes
  insertRecoveryCodes(accountId: string, codeHashes: readonly string[], now: Date, ids: readonly string[]): Promise<void>;
  /** Revokes the unused ones of an older sheet. */
  revokeRecoveryCodes(accountId: string, now: Date): Promise<void>;
  /** The account's codes that can still be spent (at most one sheet, five). */
  liveRecoveryCodes(accountId: string): Promise<readonly LiveRecoveryCode[]>;
  /** Spends the code if it is the account's, unused and not revoked. True exactly once per code. */
  spendRecoveryCode(accountId: string, codeId: string, now: Date): Promise<boolean>;
  countLiveRecoveryCodes(accountId: string): Promise<number>;

  // e-mail confirmation
  /** Ends every pending code of the account (replaced, confirmed or never delivered). */
  endConfirmations(accountId: string, now: Date): Promise<void>;
  insertConfirmation(confirmation: NewConfirmation): Promise<void>;
  confirmationsSince(accountId: string, since: Date): Promise<number>;
  /** The account's live, unexpired code, locked; undefined when there is none. */
  pendingConfirmation(accountId: string, now: Date): Promise<PendingConfirmation | undefined>;
  addConfirmationAttempt(id: string): Promise<void>;

  // stream tickets
  insertStreamTicket(ticket: NewStreamTicket): Promise<void>;
  /** Spends the ticket if it is unused, unexpired and its session is live. True exactly once per ticket. */
  redeemStreamTicket(ticketHash: string, now: Date): Promise<LiveSession | undefined>;

  // sign-up policy
  signupMode(): Promise<SignupMode>;
  setSignupMode(mode: SignupMode, now: Date): Promise<void>;
  isAllowed(email: string): Promise<boolean>;
  addAllowed(email: string, addedBy: string, now: Date): Promise<void>;
  removeAllowed(email: string): Promise<void>;
  listAllowed(): Promise<string[]>;

  // attempt counters
  attemptState(kind: AttemptKind, subject: string): Promise<AttemptState | undefined>;
  /** The state of a key, locked for update; the row is created empty when absent. */
  lockAttempt(kind: AttemptKind, subject: string, now: Date): Promise<AttemptState>;
  saveAttempt(kind: AttemptKind, subject: string, state: AttemptState): Promise<void>;
  clearAttempt(kind: AttemptKind, subject: string): Promise<void>;

  // the sweeper: each deletes at most `limit` rows and says how many it deleted
  /** Tickets past their expiry, and every ticket of a session that has expired. */
  sweepStreamTickets(now: Date, limit: number): Promise<number>;
  /** Sessions past their idle expiry that no ticket points at. */
  sweepSessions(now: Date, limit: number): Promise<number>;
  /** Confirmation codes that expired before `expiredBefore`. */
  sweepConfirmations(expiredBefore: Date, limit: number): Promise<number>;
  /** Counters whose window began before `windowStartedBefore` and that are not blocked at `now`. */
  sweepAttempts(windowStartedBefore: Date, now: Date, limit: number): Promise<number>;
}

export interface IdentityStore {
  transaction<T>(work: (tx: IdentityTx) => Promise<T>): Promise<T>;
  /** The statements of two-step sign-in (spec 18.13), a transaction of their own. */
  mfa<T>(work: (tx: MfaTx) => Promise<T>): Promise<T>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  /**
   * Whether the password matches. With no stored hash (an address nobody
   * registered) it still does the work of a real check and answers false, so
   * the time taken does not say whether the account exists.
   */
  verify(password: string, stored: string | undefined): Promise<boolean>;
}

export interface ConfirmationMail {
  readonly to: string;
  /** The six digits. They may be sent; they must never be logged. */
  readonly code: string;
  readonly expiresAt: Date;
}

export interface MailSender {
  sendConfirmationCode(message: ConfirmationMail): Promise<void>;
}
