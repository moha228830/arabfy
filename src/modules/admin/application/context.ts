import { randomBytes } from 'node:crypto';
import type { Principal } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import type { Identity } from '../../identity/index.ts';
import type { PlansService } from '../../plans/index.ts';
import type { StoresService } from '../../stores/index.ts';
import type { AdminReader, AdminStore, EntryStore } from './ports.ts';

/** What the admin use cases take from the identity module: the sign-in's first step, the live flag, the allow-list. */
export type AdminIdentity = Pick<
  Identity,
  'verifyPlatformAdmin' | 'platformAdminOf' | 'addAllowedEmail' | 'removeAllowedEmail' | 'listAllowedEmails' | 'signupMode' | 'setSignupMode'
>;

/** What they take from the stores module: the moves of the life cycle, and who is what in a store. */
export type AdminStores = Pick<StoresService, 'actorIn' | 'approveStore' | 'suspendStore' | 'unsuspendStore'>;

/** What they take from the plans module: the plans, the plan of a store as the admin reads it, and the move. */
export type AdminPlans = Pick<PlansService, 'listPlans' | 'planOf' | 'changePlan'>;

export interface AdminDeps {
  readonly store: AdminStore;
  readonly entries: EntryStore;
  readonly reader: AdminReader;
  readonly identity: AdminIdentity;
  readonly stores: AdminStores;
  readonly plans: AdminPlans;
  /** The platform's daily AI cut-off while no admin has set one (the server's configured default), in micro-dollars. */
  readonly defaultDailyCapMicroUsd?: bigint;
  readonly clock?: Clock;
  readonly random?: (size: number) => Uint8Array;
  readonly newId?: () => string;
  /** The name an authenticator app shows beside the account. */
  readonly issuer?: string;
}

export interface AdminContext {
  readonly store: AdminStore;
  readonly entries: EntryStore;
  readonly reader: AdminReader;
  readonly identity: AdminIdentity;
  readonly stores: AdminStores;
  readonly plans: AdminPlans;
  readonly defaultDailyCapMicroUsd: bigint;
  readonly clock: Clock;
  readonly random: (size: number) => Uint8Array;
  readonly newId: () => string;
  readonly issuer: string;
}

export function contextOf(deps: AdminDeps): AdminContext {
  return {
    store: deps.store,
    entries: deps.entries,
    reader: deps.reader,
    identity: deps.identity,
    stores: deps.stores,
    plans: deps.plans,
    defaultDailyCapMicroUsd: deps.defaultDailyCapMicroUsd ?? 1_000_000_000n,
    clock: deps.clock ?? systemClock,
    random: deps.random ?? randomBytes,
    newId: deps.newId ?? newId,
    issuer: deps.issuer ?? 'Arabfy',
  };
}

/** The door of every admin use case: the principal says platform admin, and identity is asked again, so a demoted admin gets nothing. */
export async function requireAdmin(ctx: AdminContext, principal: Principal | undefined): Promise<Principal> {
  if (principal === undefined) throw new AppError('unauthenticated', 'principal.missing');
  if (principal.kind !== 'platform_admin') throw new AppError('forbidden', 'auth.admin_only');
  const live = await ctx.identity.platformAdminOf(principal.id);
  if (live === undefined) throw new AppError('forbidden', 'auth.admin_only');
  return live;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

export function knownStoreId(id: string): string {
  if (!UUID.test(id)) throw new AppError('not_found', 'store.not_found');
  return id.toLowerCase();
}
