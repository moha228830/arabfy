import { randomBytes } from 'node:crypto';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { newId } from '../../../kernel/ids.ts';
import type { PaymentMethod } from '../../orders/index.ts';
import type { PaymentProvider } from '../domain/provider.ts';
import { DEFAULT_HOLD_MINUTES } from '../domain/holds.ts';
import type { PaymentsRepository } from './ports.ts';

/**
 * Why a store's provider is wanted: to start a NEW payment (only a gateway that is switched on), or to finish what was started
 * (hear a notification, give money back, ask a status: also a gateway that is paused).
 */
export type ProviderPurpose = 'new' | 'settle';

/** The gateways stores have installed (m20): a provider made for one store, from its own settings and keys. */
export interface StoreProviders {
  providerFor(storeId: string, method: PaymentMethod, purpose: ProviderPurpose): Promise<PaymentProvider | undefined>;
}

export type InboundHandoff = (
  storeId: string,
  method: PaymentMethod,
  raw: { readonly body: Uint8Array; readonly headers: Readonly<Record<string, string>>; readonly query?: Readonly<Record<string, string>> | undefined },
) => Promise<boolean>;

/** The providers a store has for a method: the store's own gateway first, then the deployment's. A method nobody takes cannot be paid. */
export interface ProviderRegistry {
  forMethod(storeId: string, method: PaymentMethod, purpose: ProviderPurpose): Promise<PaymentProvider | undefined>;
}

export interface PaymentsDeps {
  readonly repository: PaymentsRepository;
  readonly providers: readonly PaymentProvider[];
  /** The gateways stores have installed. Absent: the deployment's providers only. */
  readonly storeProviders?: StoreProviders | undefined;
  /** Hands a notification to the apps' entry when the store has the method's gateway installed; true when it did. */
  readonly inbound?: InboundHandoff | undefined;
  readonly clock?: Clock;
  readonly newId?: () => string;
  readonly random?: (size: number) => Uint8Array;
  /** How long a shopper has to pay. */
  readonly holdMinutes?: number;
}

export interface PaymentsContext {
  readonly repository: PaymentsRepository;
  readonly inbound: InboundHandoff | undefined;
  readonly providers: ProviderRegistry;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly random: (size: number) => Uint8Array;
  readonly holdMinutes: number;
}

/** One provider for a method that takes money online; two for one method is a mistake in the composition. */
export function registryOf(list: readonly PaymentProvider[], storeProviders?: StoreProviders): ProviderRegistry {
  const byMethod = new Map<PaymentMethod, PaymentProvider>();
  for (const provider of list) {
    if (byMethod.has(provider.method)) throw new Error(`two payment providers for the method ${provider.method}`);
    byMethod.set(provider.method, provider);
  }
  return { forMethod: async (storeId, method, purpose) => (await storeProviders?.providerFor(storeId, method, purpose)) ?? byMethod.get(method) };
}

export function contextOf(deps: PaymentsDeps): PaymentsContext {
  const holdMinutes = deps.holdMinutes ?? DEFAULT_HOLD_MINUTES;
  if (!Number.isInteger(holdMinutes) || holdMinutes < 1 || holdMinutes > 24 * 60) throw new RangeError('holdMinutes');
  return {
    repository: deps.repository,
    inbound: deps.inbound,
    providers: registryOf(deps.providers, deps.storeProviders),
    clock: deps.clock ?? systemClock,
    newId: deps.newId ?? newId,
    random: deps.random ?? randomBytes,
    holdMinutes,
  };
}
