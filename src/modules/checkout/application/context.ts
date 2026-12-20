// What every checkout use case shares: the repository, the clock, where ids and
// tokens come from, and the guard the merchant's use cases call first.
import { randomBytes } from 'node:crypto';
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { newId } from '../../../kernel/ids.ts';
import type { CheckoutRepository, CheckoutTx, StoreDirectory } from './ports.ts';

export interface CheckoutDeps {
  readonly repository: CheckoutRepository;
  /** The storefront's store directory: the store a subdomain names. */
  readonly stores: StoreDirectory;
  readonly clock?: Clock;
  readonly newId?: () => string;
  readonly random?: (size: number) => Uint8Array;
}

export interface CheckoutContext {
  readonly repository: CheckoutRepository;
  readonly stores: StoreDirectory;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly random: (size: number) => Uint8Array;
}

export function contextOf(deps: CheckoutDeps): CheckoutContext {
  return { repository: deps.repository, stores: deps.stores, clock: deps.clock ?? systemClock, newId: deps.newId ?? newId, random: deps.random ?? randomBytes };
}

/** Checks the scope in the actor's own store, then runs `fn` in that store's transaction. */
export async function asActor<T>(ctx: CheckoutContext, actor: Actor | undefined, scope: Scope, fn: (tx: CheckoutTx, actor: Actor) => Promise<T>): Promise<T> {
  const checked = requireScope(actor, actor?.storeId ?? '', scope);
  return ctx.repository.inStore(checked.storeId, (tx) => fn(tx, checked));
}
