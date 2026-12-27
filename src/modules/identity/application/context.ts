import type { Clock } from '../../../kernel/clock.ts';
import type { AttemptPolicy } from '../domain/attempts.ts';
import type { RandomBytes } from '../domain/secrets.ts';
import type { IdentityStore, MailSender, PasswordHasher } from './ports.ts';

/** What every identity use case is given. */
export interface IdentityContext {
  readonly store: IdentityStore;
  readonly hasher: PasswordHasher;
  readonly mail: MailSender;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly random: RandomBytes;
  readonly attempts: AttemptPolicy;
  /** Draws the QR of a two-step enrolment (spec 18.13); absent, the panel shows the secret and the address only. */
  readonly qr?: ((text: string) => string) | undefined;
}
