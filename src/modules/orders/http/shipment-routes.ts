// The merchant's routes for the parcels of an order, its returns and its waybills (spec 18.7). Every one is a `store` route, so a
// store that is not the caller's is 404 before the handler runs, and the scope declared here is the scope the use case demands again.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { DISPOSITIONS, MAX_SETTLEMENT_PARCELS, SHIPMENT_BUTTONS } from '../application/vocabulary.ts';
import type { OrdersService } from '../application/service.ts';

export type ShipmentsApi = Pick<
  OrdersService,
  'performShipment' | 'splitShipment' | 'mergeShipments' | 'createWaybill' | 'cancelWaybill' | 'refreshTracking' | 'printLabel' | 'carrierSettlements' | 'recordSettlement' | 'requestReturn' | 'decideReturn' | 'receiveReturn' | 'listReturns'
>;

const ID = z.string().max(64);
const TEXT = z.string().max(500);
const READ = { kind: 'store', scope: 'read_orders', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_orders', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/sales/orders/:orderId';

const PARCEL = z.object({ orderId: ID, shipmentId: ID });
const ORDER = z.object({ orderId: ID });
const RETURN_PARAMS = z.object({ orderId: ID, returnId: ID });
const MOVE = z.strictObject({ reason: TEXT.optional(), courierName: z.string().max(120).optional(), trackingNumber: z.string().max(120).optional(), refundedToCustomer: z.boolean().optional() });
const SPLIT = z.strictObject({ parts: z.array(z.strictObject({ orderLineId: ID, quantity: z.number().int().min(1).max(1000) })).min(1).max(50) });
const MERGE = z.strictObject({ intoId: ID });
const WAYBILL = z.strictObject({ carrierApp: z.string().min(1).max(60) });
const RETURN = z.strictObject({
  lines: z.array(z.strictObject({ lineId: ID, quantity: z.number().int().min(1).max(1000) })).min(1).max(50),
  reason: TEXT.optional(),
  refundShipping: z.boolean().optional(),
});
const SETTLEMENT = z.strictObject({
  carrierApp: z.string().min(1).max(60),
  amountMinor: z.string().max(20),
  settledOn: z.string().max(10),
  reference: z.string().max(120).optional(),
  shipmentIds: z.array(ID).min(1).max(MAX_SETTLEMENT_PARCELS),
});
const DECISION = z.strictObject({ note: TEXT.optional() });
const RECEIVE = z.strictObject({
  lines: z.array(z.strictObject({ lineId: ID, receivedQuantity: z.number().int().min(0).max(1000), disposition: z.enum(DISPOSITIONS) })).min(1).max(50),
  refundTo: z.enum(['gift_card', 'original']).optional(),
});

/** The path words of the parcel buttons: one POST each, naming the move of the parcel's table it presses. */
const PARCEL_PATHS = Object.fromEntries(SHIPMENT_BUTTONS.map((a) => [a.replaceAll('_', '-'), a] as const));

export function shipmentRoutes({ orders }: { readonly orders: ShipmentsApi }): RoutePlugin {
  return (routes: RouteScope) => {
    for (const [path, action] of Object.entries(PARCEL_PATHS)) {
      routes.post(`${BASE}/shipments/:shipmentId/${path}`, WRITE, ({ actor, request }) => {
        const { orderId, shipmentId } = parseInput(PARCEL, request.params);
        return orders.performShipment(actor, orderId, shipmentId, { ...parseInput(MOVE, request.body ?? {}), action: SHIPMENT_BUTTONS.find((a) => a === action) ?? 'prepare' });
      });
    }
    routes.post(`${BASE}/shipments/:shipmentId/split`, WRITE, ({ actor, request }) => {
      const { orderId, shipmentId } = parseInput(PARCEL, request.params);
      return orders.splitShipment(actor, orderId, shipmentId, parseInput(SPLIT, request.body).parts);
    });
    routes.post(`${BASE}/shipments/:shipmentId/merge`, WRITE, ({ actor, request }) => {
      const { orderId, shipmentId } = parseInput(PARCEL, request.params);
      return orders.mergeShipments(actor, orderId, shipmentId, parseInput(MERGE, request.body).intoId);
    });
    routes.post(`${BASE}/shipments/:shipmentId/waybill`, WRITE, ({ actor, request }) => {
      const { orderId, shipmentId } = parseInput(PARCEL, request.params);
      return orders.createWaybill(actor, orderId, shipmentId, parseInput(WAYBILL, request.body).carrierApp);
    });
    routes.delete(`${BASE}/shipments/:shipmentId/waybill`, WRITE, ({ actor, request }) => {
      const { orderId, shipmentId } = parseInput(PARCEL, request.params);
      return orders.cancelWaybill(actor, orderId, shipmentId);
    });
    routes.post(`${BASE}/shipments/:shipmentId/tracking/refresh`, WRITE, ({ actor, request }) => {
      const { orderId, shipmentId } = parseInput(PARCEL, request.params);
      return orders.refreshTracking(actor, orderId, shipmentId);
    });
    // The label of a waybill whose carrier hands it over as a file (Bosta): a PDF, shown in the browser.
    routes.get(`${BASE}/shipments/:shipmentId/label`, READ, async ({ actor, request, reply }) => {
      const { orderId, shipmentId } = parseInput(PARCEL, request.params);
      const label = await orders.printLabel(actor, orderId, shipmentId);
      return reply.type(label.contentType).header('content-disposition', 'inline; filename="label.pdf"').header('cache-control', 'private, no-store').send(Buffer.from(label.bytes));
    });

    // What each carrier owes for the cash it collected, and the payments the merchant records (spec 18.7.1).
    routes.get('/v1/stores/:storeId/sales/carrier-settlements', READ, ({ actor }) => orders.carrierSettlements(actor));
    routes.post('/v1/stores/:storeId/sales/carrier-settlements', WRITE, async ({ actor, request, reply }) => reply.code(201).send(await orders.recordSettlement(actor, parseInput(SETTLEMENT, request.body))));

    routes.get(`${BASE}/returns`, READ, ({ actor, request }) => orders.listReturns(actor, parseInput(ORDER, request.params).orderId));
    routes.post(`${BASE}/returns`, WRITE, async ({ actor, request, reply }) => {
      const { orderId } = parseInput(ORDER, request.params);
      return reply.code(201).send(await orders.requestReturn(actor, orderId, parseInput(RETURN, request.body)));
    });
    for (const [path, approve] of [['approve', true], ['refuse', false]] as const) {
      routes.post(`${BASE}/returns/:returnId/${path}`, WRITE, ({ actor, request }) => {
        const { orderId, returnId } = parseInput(RETURN_PARAMS, request.params);
        return orders.decideReturn(actor, orderId, returnId, { approve, note: parseInput(DECISION, request.body ?? {}).note });
      });
    }
    routes.post(`${BASE}/returns/:returnId/receive`, WRITE, ({ actor, request }) => {
      const { orderId, returnId } = parseInput(RETURN_PARAMS, request.params);
      return orders.receiveReturn(actor, orderId, returnId, parseInput(RECEIVE, request.body));
    });
  };
}
