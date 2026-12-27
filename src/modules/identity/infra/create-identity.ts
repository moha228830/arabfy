// The composition of the identity module on Postgres and argon2id. The
// composition root builds this once; tests build it with a fixed clock and a
// cheap hasher.
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import type { Database } from '../../../kernel/db/index.ts';
import { createUuidV7Generator } from '../../../kernel/ids.ts';
import { randomBytes } from 'node:crypto';
import type { Keyring } from '../../../kernel/secrets/index.ts';
import type { MailSender, PasswordHasher } from '../application/ports.ts';
import { createIdentity, type Identity } from '../application/service.ts';
import { DEFAULT_ATTEMPT_POLICY, type AttemptPolicy } from '../domain/attempts.ts';
import type { RandomBytes } from '../domain/secrets.ts';
import { createArgon2Hasher } from './argon2-hasher.ts';
import { createPostgresIdentityStore } from './postgres-identity-store.ts';

export interface PostgresIdentityDeps {
  readonly db: Pick<Database, 'withStore'>;
  readonly mail: MailSender;
  readonly clock?: Clock;
  readonly hasher?: PasswordHasher;
  readonly random?: RandomBytes;
  readonly attempts?: AttemptPolicy;
  /** Seals the secrets of two-step sign-in (SEC-16). Without it nobody can enrol, and an account that has it on cannot sign in. */
  readonly secrets?: Keyring | undefined;
  /** Draws the enrolment QR. */
  readonly qr?: ((text: string) => string) | undefined;
}

export function createPostgresIdentity(deps: PostgresIdentityDeps): Identity {
  const clock = deps.clock ?? systemClock;
  return createIdentity({
    store: createPostgresIdentityStore(deps.db, deps.secrets),
    qr: deps.qr,
    hasher: deps.hasher ?? createArgon2Hasher(),
    mail: deps.mail,
    clock,
    newId: createUuidV7Generator(clock),
    random: deps.random ?? randomBytes,
    attempts: deps.attempts ?? DEFAULT_ATTEMPT_POLICY,
  });
}
