// What every orders use case shares: the repository, the clock
// and where ids come from, plus the two steps the merchant's use cases take: the scope
// check, and the transaction of the actor's store.
import { randomBytes } from 'node:crypto';
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import type { Carrier } from '../domain/carrier.ts';
import type { OrdersRepository, OrdersTransaction } from './ports.ts';

/**
 * The carrier of a store's installed carrier app (spec 18.7), or undefined when the store has none by that id. Built by the composition
 * root. `new` is work that starts (a waybill): only an app that is switched on. `settle` is work already started (cancel, ask, label):
 * an app that is paused too.
 */
export interface CarrierDirectory {
  carrierFor(storeId: string, carrierApp: string, purpose?: 'new' | 'settle'): Promise<Carrier | undefined>;
}

export interface OrdersDeps {
  readonly repository: OrdersRepository;
  readonly clock?: Clock;
  readonly newId?: () => string;
  readonly random?: (size: number) => Uint8Array;
  readonly carriers?: CarrierDirectory;
}

export interface OrdersContext {
  readonly repository: OrdersRepository;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly random: (size: number) => Uint8Array;
  readonly carriers: CarrierDirectory | undefined;
}

export function contextOf(deps: OrdersDeps): OrdersContext {
  return { repository: deps.repository, clock: deps.clock ?? systemClock, newId: deps.newId ?? newId, random: deps.random ?? randomBytes, carriers: deps.carriers };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/** An id that is no uuid names nothing: it is answered like an id that is absent. */
export function knownOrderId(id: string): string {
  if (!isUuid(id)) throw new AppError('not_found', 'orders.not_found');
  return id.toLowerCase();
}

/** Checks the scope in the actor's own store, then runs `fn` in that store's transaction, stamped with who and when. */
export async function asActor<T>(ctx: OrdersContext, actor: Actor | undefined, scope: Scope, fn: (tx: OrdersTransaction, actor: Actor, at: Date) => Promise<T>): Promise<T> {
  const checked = requireScope(actor, actor?.storeId ?? '', scope);
  const at = ctx.clock.now();
  return ctx.repository.inStore(checked.storeId, { who: { kind: checked.kind, id: checked.id }, at }, (tx) => fn(tx, checked, at));
}
