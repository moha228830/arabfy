// The merchant's checkout routes (spec 10.1, 15.1): coupons, delivery zones and
// the cash-on-delivery fee, under /v1 like every panel route. They are store
// routes: another store's id is a 404 before the handler runs (TEN-4), and each
// use case checks its scope again. Settings is the resource of spec 3 and
// actor.ts: `read_settings` to look, `write_settings` to change.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { MerchantCheckout } from '../application/service.ts';

/** What the routes use of the checkout module. */
export type MerchantApi = MerchantCheckout;

export interface MerchantRoutesDeps {
  readonly checkout: MerchantApi;
}

const READ = { kind: 'store', scope: 'read_settings', storeParam: 'storeId' } as const;
const READ_CUSTOMERS = { kind: 'store', scope: 'read_customers', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_settings', storeParam: 'storeId' } as const;
// Which ways the store takes money is payment settings: never part of a custom role (spec 18.13).
const PAYMENTS = { kind: 'store', scope: 'write_payments', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId';

const COUPON_PARAMS = z.object({ couponId: z.string().max(64) });
const ZONE_PARAMS = z.object({ zoneId: z.string().max(64) });
const PAGE = z.object({ limit: z.coerce.number().int().optional(), cursor: z.string().max(64).optional() });

const MINOR = z.string().max(20);
const COUPON = z.strictObject({
  code: z.string().max(80).nullable().optional(),
  title: z.string().max(200).optional(),
  kind: z.string().max(20),
  percent: z.string().max(12).nullable().optional(),
  amountMinor: MINOR.nullable().optional(),
  buyQuantity: z.number().int().nullable().optional(),
  getQuantity: z.number().int().nullable().optional(),
  getPercent: z.string().max(12).nullable().optional(),
  scope: z.string().max(20).optional(),
  scopeIds: z.array(z.string().max(64)).max(200).optional(),
  combinable: z.boolean().optional(),
  automatic: z.boolean().optional(),
  active: z.boolean().optional(),
  maxUses: z.number().int().nullable().optional(),
  startsAt: z.string().max(40).nullable().optional(),
  expiresAt: z.string().max(40).nullable().optional(),
  minSubtotalMinor: MINOR.nullable().optional(),
  minQuantity: z.number().int().nullable().optional(),
  firstOrderOnly: z.boolean().optional(),
  segmentId: z.string().max(64).nullable().optional(),
  perCustomerLimit: z.number().int().nullable().optional(),
});
const ZONE = z.strictObject({
  nameAr: z.string().max(200).optional(),
  nameEn: z.string().max(200).optional(),
  feeMinor: MINOR,
  freeThresholdMinor: MINOR.nullable().optional(),
  active: z.boolean().optional(),
});
const SETTINGS = z.strictObject({ codFeeEnabled: z.boolean(), codFeeMinor: MINOR });

const METHODS = z.strictObject({
  methods: z
    .array(z.strictObject({ method: z.string().max(20), enabled: z.boolean(), minTotalMinor: MINOR.nullable(), maxTotalMinor: MINOR.nullable(), feeMinor: MINOR }))
    .max(10),
});

export function merchantRoutes({ checkout }: MerchantRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    // Carts left behind with a phone or an e-mail: the shopper's contact, so the customers scope reads them (spec 18.6).
    routes.get(`${BASE}/abandoned-carts`, READ_CUSTOMERS, ({ actor, request }) => checkout.listAbandonedCarts(actor, parseInput(PAGE, request.query)));

    routes.get(`${BASE}/coupons`, READ, ({ actor, request }) => checkout.listCoupons(actor, parseInput(PAGE, request.query)));
    routes.post(`${BASE}/coupons`, WRITE, async ({ actor, request, reply }) => reply.code(201).send(await checkout.createCoupon(actor, parseInput(COUPON, request.body))));
    routes.get(`${BASE}/coupons/:couponId`, READ, ({ actor, request }) => checkout.getCoupon(actor, parseInput(COUPON_PARAMS, request.params).couponId));
    routes.put(`${BASE}/coupons/:couponId`, WRITE, ({ actor, request }) =>
      checkout.updateCoupon(actor, parseInput(COUPON_PARAMS, request.params).couponId, parseInput(COUPON, request.body)),
    );
    routes.delete(`${BASE}/coupons/:couponId`, WRITE, async ({ actor, request }) => {
      await checkout.deleteCoupon(actor, parseInput(COUPON_PARAMS, request.params).couponId);
    });

    routes.get(`${BASE}/delivery-zones`, READ, ({ actor, request }) => checkout.listZones(actor, parseInput(PAGE, request.query)));
    routes.post(`${BASE}/delivery-zones`, WRITE, async ({ actor, request, reply }) => reply.code(201).send(await checkout.createZone(actor, parseInput(ZONE, request.body))));
    routes.get(`${BASE}/delivery-zones/:zoneId`, READ, ({ actor, request }) => checkout.getZone(actor, parseInput(ZONE_PARAMS, request.params).zoneId));
    routes.put(`${BASE}/delivery-zones/:zoneId`, WRITE, ({ actor, request }) =>
      checkout.updateZone(actor, parseInput(ZONE_PARAMS, request.params).zoneId, parseInput(ZONE, request.body)),
    );
    routes.delete(`${BASE}/delivery-zones/:zoneId`, WRITE, async ({ actor, request }) => {
      await checkout.deleteZone(actor, parseInput(ZONE_PARAMS, request.params).zoneId);
    });

    routes.get(`${BASE}/checkout-settings`, READ, ({ actor }) => checkout.getCheckoutSettings(actor));
    routes.put(`${BASE}/checkout-settings`, WRITE, ({ actor, request }) => checkout.saveCheckoutSettings(actor, parseInput(SETTINGS, request.body)));
    routes.get(`${BASE}/payment-methods`, READ, ({ actor }) => checkout.listPaymentMethods(actor));
    routes.put(`${BASE}/payment-methods`, PAYMENTS, ({ actor, request }) => checkout.savePaymentMethods(actor, parseInput(METHODS, request.body)));
  };
}
