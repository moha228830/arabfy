// The identity module's public surface (spec section 8): the use cases, the
// SessionAuthenticator the HTTP edge uses, and the ports infrastructure fills.
// Postgres and argon2 live in infra/ and are wired in the composition root.
export { createIdentity } from './application/service.ts';
export type { Identity } from './application/service.ts';
export { createSessionAuthenticator } from './application/sessions.ts';
export type { IdentityContext } from './application/context.ts';
export type {
  ConfirmationMail,
  IdentityStore,
  IdentityTx,
  MailSender,
  PasswordHasher,
} from './application/ports.ts';
export type { AccountView } from './application/account.ts';
export type { AdminPasswordInput, AdminPasswordResult } from './application/admin-login.ts';
export type { RegisterInput, RegisterResult } from './application/register.ts';
export type { LoginInput, LoginResult } from './application/login.ts';
export type { RecoverInput, RecoverResult, RegenerateInput } from './application/recovery.ts';
export type { ChangePasswordInput } from './application/password.ts';
export type { ConfirmEmailInput, EmailConfirmationStatus } from './application/email-confirmation.ts';
export type { StreamTicket } from './application/stream-tickets.ts';
export type { SweepOptions, SweepResult } from './application/sweeper.ts';
export { DEFAULT_ATTEMPT_POLICY } from './domain/attempts.ts';
export type { AttemptPolicy } from './domain/attempts.ts';
export { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, checkPassword } from './domain/password-policy.ts';
export type { SignupMode } from './domain/rules.ts';
export type { MfaEnrolment, MfaStatus } from './application/mfa.ts';
export type { MfaTx } from './application/mfa-ports.ts';
