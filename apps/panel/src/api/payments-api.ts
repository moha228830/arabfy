// The panel's calls for the store's payment methods (spec 18.3): the methods, each with its switch, its limits and its fee.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const store = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}`;

export const PaymentMethod = z.object({
  method: z.string(),
  enabled: z.boolean(),
  minTotalMinor: z.string().nullable(),
  maxTotalMinor: z.string().nullable(),
  feeMinor: z.string(),
  needsGateway: z.boolean(),
  version: z.number(),
});
export type PaymentMethod = z.infer<typeof PaymentMethod>;

export const PaymentMethods = z.object({ methods: z.array(PaymentMethod) });
export type PaymentMethods = z.infer<typeof PaymentMethods>;

export interface PaymentMethodBody {
  readonly method: string;
  readonly enabled: boolean;
  readonly minTotalMinor: string | null;
  readonly maxTotalMinor: string | null;
  readonly feeMinor: string;
}

export function createPaymentsApi(http: Http) {
  return {
    payments: {
      methods: (storeId: string) => http.json('GET', `${store(storeId)}/payment-methods`, { schema: PaymentMethods }),
      save: (storeId: string, methods: readonly PaymentMethodBody[]) => http.json('PUT', `${store(storeId)}/payment-methods`, { body: { methods }, schema: PaymentMethods }),
    },
  };
}
