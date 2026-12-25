// Cash on delivery and manual transfer as providers (spec 18.3): they take no money online, so they start nothing, hear
// nothing, give nothing back through any server and know no payment. The merchant collects and returns by hand.
import type { PaymentMethod } from '../../orders/index.ts';
import type { PaymentProvider } from '../domain/provider.ts';

function offline(method: PaymentMethod): PaymentProvider {
  return {
    method,
    start: () => Promise.resolve({ kind: 'offline' }),
    parseNotification: () => Promise.resolve(undefined),
    refund: () => Promise.resolve({ kind: 'offline' }),
    status: () => Promise.resolve('unknown'),
  };
}

export const cashOnDeliveryProvider: PaymentProvider = offline('cod');
export const manualTransferProvider: PaymentProvider = offline('manual');

/** What every deployment has. A gateway for the card method is added only by an installed gateway (m20) or, in a test, by hand. */
export const BUILTIN_PROVIDERS: readonly PaymentProvider[] = [cashOnDeliveryProvider, manualTransferProvider];
