// Shared set-up for the stores tests: a database, a fixed clock, the service
// wired to Postgres, and small helpers to make accounts, stores and actors.
// Every instant the code under test sees comes from the fixed clock, so a test
// moves time by calling advance().
import { randomUUID } from 'node:crypto';
import { createFixedClock, type FixedClock } from '../../src/kernel/clock.ts';
import { OWNER_SCOPES, type Actor, type Principal } from '../../src/kernel/actor.ts';
import { createStoresService, type StoresService, type StoreSummary } from '../../src/modules/stores/index.ts';
import { createPostgresStores } from '../../src/modules/stores/infra/postgres-stores.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

export const START = new Date('2027-01-10T10:00:00.000Z');
export const DAY = 24 * 60 * 60 * 1000;

const SEED_HASH = `$argon2id$v=19$m=16,t=2,p=1${'a'.repeat(22)}${'b'.repeat(43)}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Makes the account row a store's owner or member must have (migration 0009 keys both to accounts). Anything that is not an id is left alone. */
export async function ensureAccount(td: TestDatabase, who: string | { readonly id: string } | undefined): Promise<void> {
  const id = typeof who === 'string' ? who : who?.id;
  if (id === undefined || !UUID.test(id)) return;
  await td.admin.query(
    'INSERT INTO accounts (id, email, password_hash, created_at) VALUES ($1, $2, $3, now()) ON CONFLICT DO NOTHING',
    [id, `${id}@seed.test`, SEED_HASH],
  );
}

export interface Rig {
  readonly td: TestDatabase;
  readonly clock: FixedClock;
  /** The use cases, with the accounts a test names made first: most tests are about stores, not sign-up. */
  readonly service: StoresService;
  /** The use cases exactly as the application runs them: an account that does not exist is refused. */
  readonly strict: StoresService;
  /** The account ids the stores module asked "is this e-mail confirmed?" about, in order. */
  readonly emailAsked: string[];
}

export async function createRig(): Promise<Rig> {
  const td = await createTestDatabase({ poolMax: 10 });
  const clock = createFixedClock(START);
  const emailAsked: string[] = [];
  // What main.ts fills from identity: here it reads the accounts table the same way.
  const accountEmail = {
    async emailConfirmed(accountId: string): Promise<boolean> {
      emailAsked.push(accountId);
      const r = await td.admin.query<{ confirmed: boolean }>('SELECT email_confirmed_at IS NOT NULL AS confirmed FROM accounts WHERE id = $1', [accountId]);
      return r.rows[0]?.confirmed === true;
    },
  };
  const strict = createStoresService({ repository: createPostgresStores(td.db, clock), clock, accountEmail });
  const service: StoresService = {
    ...strict,
    async createStore(principal, input) {
      await ensureAccount(td, principal);
      return strict.createStore(principal, input);
    },
    async inviteStaff(actor, input) {
      await ensureAccount(td, input.accountId);
      return strict.inviteStaff(actor, input);
    },
  };
  return { td, clock, service, strict, emailAsked };
}

export function account(): Principal {
  return { kind: 'account', id: randomUUID() };
}

export function admin(): Principal {
  return { kind: 'platform_admin', id: randomUUID() };
}

let counter = 0;

export function uniqueSubdomain(prefix = 'shop'): string {
  counter += 1;
  return `${prefix}-${counter}-${Math.random().toString(36).slice(2, 7)}`;
}

/** The account has proved its address (what identity records). */
export async function confirmEmail(rig: Rig, who: { readonly id: string }): Promise<void> {
  await ensureAccount(rig.td, who);
  await rig.td.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE id = $1', [who.id]);
}

/** A new store owned by `owner` (a fresh account when none is given). */
export async function makeStore(
  rig: Rig,
  owner: Principal = account(),
  input: { name?: string; subdomain?: string; confirmed?: boolean } = {},
): Promise<{ owner: Principal; store: StoreSummary }> {
  // Most tests are about stores, not about the owner's mailbox: the owner has confirmed unless the test says not.
  if (input.confirmed !== false) await confirmEmail(rig, owner);
  const store = await rig.service.createStore(owner, {
    name: input.name ?? 'Test shop',
    subdomain: input.subdomain ?? uniqueSubdomain(),
    currency: 'SAR',
  });
  return { owner, store };
}

/** The actor the edge would build for the owner, without going through the resolver. */
export function ownerActor(principal: Principal, storeId: string): Actor {
  return { kind: 'owner', id: principal.id, storeId, scopes: OWNER_SCOPES };
}

export function adminActor(principal: Principal, storeId: string): Actor {
  return { kind: 'platform_admin', id: principal.id, storeId, scopes: new Set() };
}

export async function mustActor(rig: Rig, principal: Principal, storeId: string): Promise<Actor> {
  const actor = await rig.service.actorIn(principal, storeId);
  if (actor === undefined) throw new Error('expected an actor');
  return actor;
}

export async function countRows(rig: Rig, table: 'stores' | 'store_members' | 'locations'): Promise<number> {
  const r = await rig.td.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
  return Number(r.rows[0]?.n ?? 0);
}

/** Moves the store to `status` by hand, as a superuser repairing a row would. */
export async function forceStatus(
  rig: Rig,
  storeId: string,
  status: string,
  at: Date = rig.clock.now(),
  closedFrom: 'active' | 'suspended' = 'active',
): Promise<void> {
  await rig.td.admin.query(
    `UPDATE stores SET status = $2,
       closed_at = CASE WHEN $2 IN ('closed', 'deleted') THEN $3::timestamptz END,
       closed_from = CASE WHEN $2 = 'closed' THEN $4::text END,
       suspended_at = CASE WHEN $2 = 'suspended' THEN $3::timestamptz END,
       deleted_at = CASE WHEN $2 = 'deleted' THEN $3::timestamptz END
     WHERE id = $1`,
    [storeId, status, at, closedFrom],
  );
}

/** A store made and then approved by a platform admin, through the use cases. */
export async function makeActiveStore(
  rig: Rig,
  owner: Principal = account(),
  input: { name?: string; subdomain?: string } = {},
): Promise<{ owner: Principal; store: StoreSummary }> {
  const made = await makeStore(rig, owner, input);
  await rig.service.approveStore(adminActor(admin(), made.store.id));
  return made;
}
