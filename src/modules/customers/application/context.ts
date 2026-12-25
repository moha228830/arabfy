import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { CustomersRepository, CustomersTx } from './ports.ts';

export interface CustomersDeps {
  readonly repository: CustomersRepository;
  readonly clock?: Clock;
}

export interface CustomersContext {
  readonly repository: CustomersRepository;
  readonly clock: Clock;
}

export function contextOf(deps: CustomersDeps): CustomersContext {
  return { repository: deps.repository, clock: deps.clock ?? systemClock };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const isUuid = (value: string): boolean => UUID.test(value);

/** An id that is no uuid names nothing: it is answered like an id that is absent. */
export function knownId(id: string, code: string): string {
  if (!isUuid(id)) throw new AppError('not_found', code);
  return id.toLowerCase();
}

/** Checks the scope in the actor's own store, then runs `fn` in that store's transaction. */
export async function asActor<T>(ctx: CustomersContext, actor: Actor | undefined, scope: Scope, fn: (tx: CustomersTx, actor: Actor, at: Date) => Promise<T>): Promise<T> {
  const checked = requireScope(actor, actor?.storeId ?? '', scope);
  return ctx.repository.inStore(checked.storeId, (tx) => fn(tx, checked, ctx.clock.now()));
}

