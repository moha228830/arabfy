// The identity use cases, bound to their dependencies. This is the object the
// HTTP edge holds; it never sees a table.
import type { Principal } from '../../../kernel/actor.ts';
import type { SessionAuthenticator } from '../../../kernel/http/auth.ts';
import type { SignupMode } from '../domain/rules.ts';
import { me, type AccountView } from './account.ts';
import { confirmMfa, disableMfa, mfaEnabledAmong, mfaStatus, startMfa, type MfaEnrolment, type MfaStatus } from './mfa.ts';
import {
  addAllowedEmail,
  listAllowedEmails,
  removeAllowedEmail,
  setSignupMode,
  signupMode,
} from './admin.ts';
import type { IdentityContext } from './context.ts';
import {
  confirmEmail,
  emailConfirmationStatus,
  requestEmailConfirmation,
  type ConfirmEmailInput,
  type EmailConfirmationStatus,
} from './email-confirmation.ts';
import { verifyPlatformAdmin, type AdminPasswordInput, type AdminPasswordResult } from './admin-login.ts';
import { emailsOf, isEmailConfirmed, platformAdminOf } from './platform-admin.ts';
import { login, type LoginInput, type LoginResult } from './login.ts';
import { changePassword, type ChangePasswordInput } from './password.ts';
import {
  recover,
  regenerateRecoveryCodes,
  type RecoverInput,
  type RecoverResult,
  type RegenerateInput,
} from './recovery.ts';
import { sweepExpired, type SweepOptions, type SweepResult } from './sweeper.ts';
import { register, type RegisterInput, type RegisterResult } from './register.ts';
import { createSessionAuthenticator, logout } from './sessions.ts';
import { issueStreamTicket, redeemStreamTicket, type StreamTicket } from './stream-tickets.ts';

export interface Identity {
  /** What the HTTP edge hands to the request pipeline: every session is an account (merchant surface). */
  readonly authenticator: SessionAuthenticator;
  /**
   * The admin host's lookup (m7): the platform_admin Principal of an account that holds the flag
   * now, or undefined. The only way to a platform_admin Principal.
   */
  platformAdminOf(accountId: string): Promise<Principal | undefined>;
  /** The admin host's password step, with the second step inside the attempt budget (spec 8). */
  verifyPlatformAdmin(input: AdminPasswordInput): Promise<AdminPasswordResult>;
  /** Whether the account's address is proved: what the stores module asks before a store is approved (spec 8). */
  isEmailConfirmed(accountId: string): Promise<boolean>;
  /** The addresses of accounts, by id: what the staff screen shows beside each member. Unknown ids are absent. */
  emailsOf(accountIds: readonly string[]): Promise<ReadonlyMap<string, string>>;

  // Two-step sign-in (spec 18.13).
  mfaStatus(principal: Principal | undefined): Promise<MfaStatus>;
  startMfa(principal: Principal | undefined, input: { readonly password: string; readonly ip: string }): Promise<MfaEnrolment>;
  confirmMfa(principal: Principal | undefined, input: { readonly code: string; readonly ip: string }): Promise<{ readonly recoveryCodes: readonly string[] }>;
  disableMfa(principal: Principal | undefined, input: { readonly password: string; readonly code: string; readonly ip: string }): Promise<void>;
  /** Those of these accounts that have it on: what a store that requires it asks. */
  mfaEnabledAmong(accountIds: readonly string[]): Promise<ReadonlySet<string>>;

  register(input: RegisterInput): Promise<RegisterResult>;
  login(input: LoginInput): Promise<LoginResult>;
  /** Never fails. */
  logout(sessionToken: string): Promise<void>;
  me(principal: Principal | undefined): Promise<AccountView>;
  recover(input: RecoverInput): Promise<RecoverResult>;
  regenerateRecoveryCodes(
    principal: Principal | undefined,
    input: RegenerateInput,
  ): Promise<{ readonly recoveryCodes: readonly string[] }>;
  changePassword(principal: Principal | undefined, input: ChangePasswordInput): Promise<void>;

  emailConfirmationStatus(principal: Principal | undefined): Promise<EmailConfirmationStatus>;
  requestEmailConfirmation(principal: Principal | undefined): Promise<void>;
  confirmEmail(principal: Principal | undefined, input: ConfirmEmailInput): Promise<void>;

  issueStreamTicket(sessionToken: string): Promise<StreamTicket>;
  redeemStreamTicket(ticket: string): Promise<Principal | undefined>;

  addAllowedEmail(principal: Principal | undefined, email: string): Promise<void>;
  removeAllowedEmail(principal: Principal | undefined, email: string): Promise<void>;
  listAllowedEmails(principal: Principal | undefined): Promise<string[]>;
  signupMode(principal: Principal | undefined): Promise<SignupMode>;
  setSignupMode(principal: Principal | undefined, mode: SignupMode): Promise<void>;

  /** The worker's (not scheduled yet): deletes expired sessions, tickets, confirmation codes and old attempt counters. */
  sweepExpired(options?: SweepOptions): Promise<SweepResult>;
}

export function createIdentity(ctx: IdentityContext): Identity {
  return {
    authenticator: createSessionAuthenticator(ctx),
    platformAdminOf: (accountId) => platformAdminOf(ctx, accountId),
    verifyPlatformAdmin: (input) => verifyPlatformAdmin(ctx, input),
    isEmailConfirmed: (accountId) => isEmailConfirmed(ctx, accountId),
    emailsOf: (accountIds) => emailsOf(ctx, accountIds),
    mfaStatus: (principal) => mfaStatus(ctx, principal),
    startMfa: (principal, input) => startMfa(ctx, principal, input),
    confirmMfa: (principal, input) => confirmMfa(ctx, principal, input),
    disableMfa: (principal, input) => disableMfa(ctx, principal, input),
    mfaEnabledAmong: (ids) => mfaEnabledAmong(ctx, ids),
    register: (input) => register(ctx, input),
    login: (input) => login(ctx, input),
    logout: (token) => logout(ctx, token),
    me: (principal) => me(ctx, principal),
    recover: (input) => recover(ctx, input),
    regenerateRecoveryCodes: (principal, input) => regenerateRecoveryCodes(ctx, principal, input),
    changePassword: (principal, input) => changePassword(ctx, principal, input),
    emailConfirmationStatus: (principal) => emailConfirmationStatus(ctx, principal),
    requestEmailConfirmation: (principal) => requestEmailConfirmation(ctx, principal),
    confirmEmail: (principal, input) => confirmEmail(ctx, principal, input),
    issueStreamTicket: (token) => issueStreamTicket(ctx, token),
    redeemStreamTicket: (ticket) => redeemStreamTicket(ctx, ticket),
    addAllowedEmail: (principal, email) => addAllowedEmail(ctx, principal, email),
    removeAllowedEmail: (principal, email) => removeAllowedEmail(ctx, principal, email),
    listAllowedEmails: (principal) => listAllowedEmails(ctx, principal),
    signupMode: (principal) => signupMode(ctx, principal),
    setSignupMode: (principal, mode) => setSignupMode(ctx, principal, mode),
    sweepExpired: (options) => sweepExpired(ctx, options),
  };
}
