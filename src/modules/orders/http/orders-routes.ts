// The merchant's order routes (spec 10.3, 10.5): the list and one order, the actions that
// move it, its history, the daily tools, the block list and the settings. Every one is a
// `store` route, so a store that is not the caller's is 404 before the handler runs (TEN-4),
// and the scope in the declaration is the scope the use case demands again.
//
// The paths sit under /sales so that they are orders' own: /orders, /customers and
// /settings belong to the permission-table fixtures (test/support/http-fixture.ts).
import { z } from 'zod';
import { AppError } from '../../../kernel/errors.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { OrderAction } from '../application/vocabulary.ts';
import { FULFILMENT_STATUSES, ORDER_STATUSES, PAYMENT_STATUSES } from '../application/vocabulary.ts';
import type { OrdersService } from '../application/service.ts';

/** What the order routes use of the orders module. */
export type OrdersApi = Pick<
  OrdersService,
  | 'listOrders'
  | 'getOrder'
  | 'orderHistory'
  | 'perform'
  | 'refundOrder'
  | 'paymentLedger'
  | 'orderSheet'
  | 'whatsappLink'
  | 'collectionList'
  | 'getSettings'
  | 'updateSettings'
  | 'listBlocked'
  | 'blockPhone'
  | 'unblockPhone'
  | 'eraseShopper'
>;

const ID = z.string().max(64);
const TEXT = z.string().max(500);
const COURIER = z.string().max(120);
const READ = { kind: 'store', scope: 'read_orders', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_orders', storeParam: 'storeId' } as const;
const READ_CUSTOMERS = { kind: 'store', scope: 'read_customers', storeParam: 'storeId' } as const;
const OWNER_ONLY = { kind: 'store', scope: 'write_staff', storeParam: 'storeId' } as const;
const WRITE_CUSTOMERS = { kind: 'store', scope: 'write_customers', storeParam: 'storeId' } as const;
const READ_SETTINGS = { kind: 'store', scope: 'read_settings', storeParam: 'storeId' } as const;
const WRITE_SETTINGS = { kind: 'store', scope: 'write_settings', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/sales';

const ORDER_PARAMS = z.object({ orderId: ID });
const ENTRY_PARAMS = z.object({ entryId: ID });
const LIST = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  fulfilmentStatus: z.enum(FULFILMENT_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  phone: z.string().max(40).optional(),
  number: z.coerce.number().int().optional(),
  overdue: z.enum(['true', 'false']).optional(),
  lateConfirm: z.enum(['true', 'false']).optional(),
  name: z.string().max(120).optional(),
  createdFrom: z.iso.datetime().optional(),
  createdBefore: z.iso.datetime().optional(),
  limit: z.coerce.number().int().optional(),
  after: z.string().max(200).optional(),
});
const WHATSAPP = z.object({ kind: z.enum(['confirm', 'update']).default('update') });
const BLOCK = z.strictObject({ phone: z.string().max(40), reason: z.string().max(300).optional() });
const ERASE = z.strictObject({ phone: z.string().max(40) });
const SETTINGS = z.strictObject({
  confirmTimeoutHours: z.number().int().optional(),
  lineQuantityCap: z.number().int().optional(),
  autoConfirm: z.boolean().optional(),
  manualPaymentInstructions: z.string().max(2000).optional(),
  manualPaymentInstructionsEn: z.string().max(2000).optional(),
  whatsappButton: z.boolean().optional(),
  whatsappNumber: z.string().max(40).optional(),
});

const NONE = z.strictObject({});
const REASON = z.strictObject({ reason: TEXT.optional() });
const REASON_REQUIRED = z.strictObject({ reason: TEXT });
const COURIER_BODY = z.strictObject({ courierName: COURIER.optional(), trackingNumber: COURIER.optional(), clearCourier: z.boolean().optional() });
const REFUND = z.strictObject({ refundedToCustomer: z.boolean().optional() });
const CANCEL = z.strictObject({ reason: TEXT.optional(), refundedToCustomer: z.boolean().optional() });
const REFUND_LINE = z.strictObject({ lineId: ID, quantity: z.number().int().min(1).max(1000), restock: z.boolean().optional() });
/** A partial refund (spec 18.3): a quantity of some lines, the shipping if the merchant wants it back, and why. */
const REFUND_BODY = z.strictObject({ lines: z.array(REFUND_LINE).min(1).max(100), shippingMinor: z.string().regex(/^[0-9]{1,15}$/u).optional(), reason: TEXT.optional(), refundTo: z.enum(['gift_card', 'original']).optional() });
const RETURN = z.strictObject({ refundedToCustomer: z.boolean().optional(), restock: z.boolean().optional(), reason: TEXT.optional() });

/** The buttons of the panel: one POST each, naming the action of the table of moves it presses. */
const ACTION_ROUTES: readonly { readonly path: string; readonly action: OrderAction; readonly body: z.ZodType<object> }[] = [
  { path: 'confirm', action: 'confirm', body: NONE },
  { path: 'reject', action: 'reject', body: REASON },
  { path: 'cancel', action: 'cancel', body: CANCEL },
  { path: 'prepare', action: 'prepare', body: NONE },
  { path: 'ship', action: 'ship', body: COURIER_BODY },
  { path: 'deliver', action: 'deliver', body: NONE },
  { path: 'fail', action: 'fail', body: REASON },
  { path: 'retry', action: 'retry', body: COURIER_BODY },
  { path: 'return-to-merchant', action: 'back', body: REFUND },
  { path: 'collect', action: 'collect', body: NONE },
  { path: 'uncollect', action: 'fix_uncollect', body: REASON_REQUIRED },
  { path: 'undeliver', action: 'fix_undeliver', body: REASON_REQUIRED },
  { path: 'return', action: 'return_after', body: RETURN },
];

export function ordersRoutes({ orders }: { readonly orders: OrdersApi }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(`${BASE}/orders`, READ, ({ actor, request }) => {
      const q = parseInput(LIST, request.query);
      return orders.listOrders(actor, {
        status: q.status,
        fulfilmentStatus: q.fulfilmentStatus,
        paymentStatus: q.paymentStatus,
        phone: q.phone,
        number: q.number,
        overdue: q.overdue === undefined ? undefined : q.overdue === 'true',
        lateConfirm: q.lateConfirm === 'true' ? true : undefined,
        name: q.name,
        createdFrom: q.createdFrom === undefined ? undefined : new Date(q.createdFrom),
        createdBefore: q.createdBefore === undefined ? undefined : new Date(q.createdBefore),
        limit: q.limit,
        after: q.after,
      });
    });
    routes.get(`${BASE}/orders/to-collect`, READ, ({ actor }) => orders.collectionList(actor));
    routes.get(`${BASE}/orders/:orderId`, READ, ({ actor, request }) => orders.getOrder(actor, parseInput(ORDER_PARAMS, request.params).orderId));
    routes.get(`${BASE}/orders/:orderId/history`, READ, ({ actor, request }) => orders.orderHistory(actor, parseInput(ORDER_PARAMS, request.params).orderId));
    routes.get(`${BASE}/orders/:orderId/payments`, READ, ({ actor, request }) => orders.paymentLedger(actor, parseInput(ORDER_PARAMS, request.params).orderId));
    routes.post(`${BASE}/orders/:orderId/refunds`, WRITE, async ({ actor, request, reply }) => {
      const { orderId } = parseInput(ORDER_PARAMS, request.params);
      const body = parseInput(REFUND_BODY, request.body);
      return reply.code(201).send(await orders.refundOrder(actor, orderId, { lines: body.lines, shippingMinor: body.shippingMinor, reason: body.reason, refundTo: body.refundTo }));
    });
    routes.get(`${BASE}/orders/:orderId/sheet`, READ, ({ actor, request }) => orders.orderSheet(actor, parseInput(ORDER_PARAMS, request.params).orderId));
    routes.get(`${BASE}/orders/:orderId/whatsapp`, READ, ({ actor, request }) =>
      orders.whatsappLink(actor, parseInput(ORDER_PARAMS, request.params).orderId, parseInput(WHATSAPP, request.query).kind),
    );

    for (const { path, action, body } of ACTION_ROUTES) {
      routes.post(`${BASE}/orders/:orderId/${path}`, WRITE, ({ actor, request }) => {
        const { orderId } = parseInput(ORDER_PARAMS, request.params);
        return orders.perform(actor, orderId, { ...parseInput(body, request.body ?? {}), action });
      });
    }

    routes.get(`${BASE}/blocklist`, READ_CUSTOMERS, ({ actor }) => orders.listBlocked(actor));
    routes.post(`${BASE}/blocklist`, WRITE_CUSTOMERS, async ({ actor, request, reply }) => {
      const { phone, reason } = parseInput(BLOCK, request.body);
      return reply.code(201).send(await orders.blockPhone(actor, { phone, reason }));
    });
    routes.delete(`${BASE}/blocklist/:entryId`, WRITE_CUSTOMERS, async ({ actor, request }) => {
      await orders.unblockPhone(actor, parseInput(ENTRY_PARAMS, request.params).entryId);
    });

    // Erasing a shopper (SEC-10) is the owner's alone, whatever scopes a staff member holds; the use case audits it without any detail of the shopper.
    // Owner only, declared in the access itself (no staff group holds write_staff), so the permission table says so too.
    routes.post(`${BASE}/shoppers/erase`, OWNER_ONLY, ({ actor, request }) => {
      if (actor.kind !== 'owner') throw new AppError('forbidden', 'orders.owner_only');
      return orders.eraseShopper(actor, parseInput(ERASE, request.body));
    });

    routes.get(`${BASE}/settings`, READ_SETTINGS, ({ actor }) => orders.getSettings(actor));
    routes.put(`${BASE}/settings`, WRITE_SETTINGS, ({ actor, request }) => {
      const body = parseInput(SETTINGS, request.body);
      return orders.updateSettings(actor, {
        ...(body.confirmTimeoutHours === undefined ? {} : { confirmTimeoutHours: body.confirmTimeoutHours }),
        ...(body.lineQuantityCap === undefined ? {} : { lineQuantityCap: body.lineQuantityCap }),
        ...(body.autoConfirm === undefined ? {} : { autoConfirm: body.autoConfirm }),
        ...(body.manualPaymentInstructions === undefined ? {} : { manualPaymentInstructions: body.manualPaymentInstructions }),
        ...(body.manualPaymentInstructionsEn === undefined ? {} : { manualPaymentInstructionsEn: body.manualPaymentInstructionsEn }),
        ...(body.whatsappButton === undefined ? {} : { whatsappButton: body.whatsappButton }),
        ...(body.whatsappNumber === undefined ? {} : { whatsappNumber: body.whatsappNumber }),
      });
    });
  };
}
