// Shared set-up for the admin tests: a real database, a fixed clock, the identity, stores and
// admin modules on it, an admin account that signed in through the real two steps, and a
// merchant with a store. Every instant comes from the one fixed clock; a test moves time with it.
import { setPlatformDailyLimit } from '../../src/modules/studio/infra/usage/limit-writes.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import { parseKeyring, type Keyring } from '../../src/kernel/secrets/keyring.ts';
import type { Principal } from '../../src/kernel/actor.ts';
import { createAdmin, type Admin } from '../../src/modules/admin/index.ts';
import { totpCode } from '../../src/modules/admin/domain/totp.ts';
import { createPostgresAdmin } from '../../src/modules/admin/infra/create-admin.ts';
import type { Identity } from '../../src/modules/identity/index.ts';
import { createPlansService, type PlansService } from '../../src/modules/plans/index.ts';
import { planRepository } from '../../src/compose/plan-repository.ts';
import { createArgon2Hasher } from '../../src/modules/identity/infra/argon2-hasher.ts';
import { createPostgresIdentity } from '../../src/modules/identity/infra/create-identity.ts';
import { createFakeMail, freshIp } from '../identity/kit.ts';
import { createRig, makeActiveStore, makeStore, ownerActor, START, type Rig } from '../stores/kit.ts';

export { START, freshIp };
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const PASSWORD = 'correct horse battery';

export interface AdminRig {
  readonly stores: Rig;
  readonly identity: Identity;
  readonly admin: Admin;
  readonly plans: PlansService;
}

/** A key every admin test seals second-step secrets with: made new for each run, never written anywhere. */
const THROWAWAY_KEYS = parseKeyring(`test:${randomBytes(32).toString('base64')}`, 'test');

/** `secrets` null means no key is configured at all. */
export async function createAdminRig(defaultDailyCapMicroUsd?: bigint, secrets: Keyring | null = THROWAWAY_KEYS): Promise<AdminRig> {
  return createAdminRigOn(await createRig(), defaultDailyCapMicroUsd, secrets);
}

/** The admin module on a database some other rig already made (the orders rig, for the day totals). */
export function createAdminRigOn(stores: Rig, defaultDailyCapMicroUsd?: bigint, secrets: Keyring | null = THROWAWAY_KEYS): AdminRig {
  const identity = createPostgresIdentity({
    db: stores.td.db,
    mail: createFakeMail(),
    clock: stores.clock,
    hasher: createArgon2Hasher({ memoryKiB: 16, passes: 2, parallelism: 1 }),
  });
  const plans = createPlansService({ repository: planRepository(stores.td.db), clock: stores.clock });
  const admin = createPostgresAdmin({ db: stores.td.db, setPlatformDailyLimit, identity, stores: stores.strict, plans, clock: stores.clock, ...(secrets === null ? {} : { secrets }), ...(defaultDailyCapMicroUsd === undefined ? {} : { defaultDailyCapMicroUsd }) });
  return { stores, identity, admin, plans };
}

export { createAdmin };

let counter = 0;

export interface AdminAccount {
  readonly accountId: string;
  readonly email: string;
  readonly principal: Principal;
  /** Filled once the two steps are done. */
  secret: string | undefined;
}

/** An account that holds the flag, made the way an operator would on the server (the application cannot). */
export async function makeAdminAccount(rig: AdminRig): Promise<AdminAccount> {
  counter += 1;
  const accountId = randomUUID();
  const email = `admin${counter}-${accountId.slice(0, 6)}@example.com`;
  const hash = await createArgon2Hasher({ memoryKiB: 16, passes: 2, parallelism: 1 }).hash(PASSWORD);
  await rig.stores.td.admin.query('INSERT INTO accounts (id, email, password_hash, email_confirmed_at, is_platform_admin, created_at) VALUES ($1, $2, $3, now(), true, now())', [
    accountId,
    email,
    hash,
  ]);
  return { accountId, email, principal: { kind: 'platform_admin', id: accountId }, secret: undefined };
}

export interface SignedIn {
  readonly account: AdminAccount;
  readonly sessionToken: string;
  readonly csrfToken: string;
  readonly recoveryCodes: readonly string[];
  readonly secret: string;
}

/** The real sign-in: password, then the secret shown, then the first code. The clock is on the step the code was made for. */
export async function signInAdmin(rig: AdminRig, account?: AdminAccount): Promise<SignedIn> {
  const who = account ?? (await makeAdminAccount(rig));
  const ip = freshIp();
  const first = await rig.admin.signIn({ email: who.email, password: PASSWORD, ip });
  if (first.status !== 'mfa_enrol') throw new Error(`expected the secret to be shown, got ${first.status}`);
  const done = await rig.admin.signIn({ email: who.email, password: PASSWORD, ip, code: totpCode(first.secret, rig.stores.clock.now()) });
  if (done.status !== 'ok' || done.recoveryCodes === undefined) throw new Error('expected a session and a sheet of recovery codes');
  who.secret = first.secret;
  return { account: who, sessionToken: done.sessionToken, csrfToken: done.csrfToken, recoveryCodes: done.recoveryCodes, secret: first.secret };
}

/** A merchant with a store waiting for review, or an approved one. */
export async function merchantStore(rig: AdminRig, approved = false) {
  const made = approved ? await makeActiveStore(rig.stores) : await makeStore(rig.stores);
  return { owner: made.owner, store: made.store, ownerActor: ownerActor(made.owner, made.store.id) };
}

export function code(secret: string, rig: AdminRig, afterMs = 0): string {
  return totpCode(secret, new Date(rig.stores.clock.now().getTime() + afterMs));
}
