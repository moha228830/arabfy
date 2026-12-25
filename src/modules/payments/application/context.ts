import { randomBytes } from 'node:crypto';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { newId } from '../../../kernel/ids.ts';
import type { PaymentMethod } from '../../orders/index.ts';
import type { PaymentProvider } from '../domain/provider.ts';
import { DEFAULT_HOLD_MINUTES } from '../domain/holds.ts';
import type { PaymentsRepository } from './ports.ts';

/** The providers a deployment has, by the method each takes. A method nobody takes cannot be paid. */
export interface ProviderRegistry {
  forMethod(method: PaymentMethod): PaymentProvider | undefined;
}

export interface PaymentsDeps {
  readonly repository: PaymentsRepository;
  readonly providers: readonly PaymentProvider[];
  readonly clock?: Clock;
  readonly newId?: () => string;
  readonly random?: (size: number) => Uint8Array;
  /** How long a shopper has to pay. */
  readonly holdMinutes?: number;
}

export interface PaymentsContext {
  readonly repository: PaymentsRepository;
  readonly providers: ProviderRegistry;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly random: (size: number) => Uint8Array;
  readonly holdMinutes: number;
}

/** One provider for a method that takes money online; two for one method is a mistake in the composition. */
export function registryOf(list: readonly PaymentProvider[]): ProviderRegistry {
  const byMethod = new Map<PaymentMethod, PaymentProvider>();
  for (const provider of list) {
    if (byMethod.has(provider.method)) throw new Error(`two payment providers for the method ${provider.method}`);
    byMethod.set(provider.method, provider);
  }
  return { forMethod: (method) => byMethod.get(method) };
}

export function contextOf(deps: PaymentsDeps): PaymentsContext {
  const holdMinutes = deps.holdMinutes ?? DEFAULT_HOLD_MINUTES;
  if (!Number.isInteger(holdMinutes) || holdMinutes < 1 || holdMinutes > 24 * 60) throw new RangeError('holdMinutes');
  return {
    repository: deps.repository,
    providers: registryOf(deps.providers),
    clock: deps.clock ?? systemClock,
    newId: deps.newId ?? newId,
    random: deps.random ?? randomBytes,
    holdMinutes,
  };
}
