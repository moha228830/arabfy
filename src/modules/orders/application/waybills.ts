// A parcel's waybill with a carrier (spec 18.7): made, cancelled, and its tracking read. The call to the carrier is made outside any
// database transaction (a slow carrier holds no lock), with a reference that is the parcel's own, so asking twice makes one waybill.
// The waybill and its label are saved on the parcel; the parcel's state moves only by the parcel's table, never by this file.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { COD_METHOD } from '../domain/payment-methods.ts';
import type { Carrier, CarrierParcel } from '../domain/carrier.ts';
import { SHIPPED } from '../domain/shipments.ts';
import type { OrderDetail, OrderView, ShipmentView } from '../domain/types.ts';
import { detailOf } from './actions.ts';
import { asActor, knownOrderId, type OrdersContext } from './context.ts';
import { applyTracking } from './tracking.ts';

const EARLY: readonly string[] = [SHIPPED.unfulfilled, SHIPPED.preparing];

function shipmentIn(order: OrderView, shipmentId: string): ShipmentView {
  const found = order.shipments.find((s) => s.id === shipmentId);
  if (found === undefined) throw new AppError('not_found', 'orders.shipment_not_found');
  return found;
}

async function carrierOf(ctx: OrdersContext, storeId: string, app: string): Promise<Carrier> {
  const carrier = await ctx.carriers?.carrierFor(storeId, app);
  if (carrier === undefined) throw new AppError('conflict', 'orders.carrier_unavailable');
  return carrier;
}

function parcelOf(storeId: string, order: OrderView, shipment: ShipmentView): CarrierParcel {
  const items = shipment.lines.map((l) => {
    const line = order.lines.find((o) => o.id === l.orderLineId);
    return { title: (order.language === 'ar' ? line?.titleAr : line?.titleEn) ?? '', quantity: l.quantity };
  });
  return {
    storeId,
    reference: shipment.id,
    orderNumber: order.number,
    recipient: { name: order.customer.name, phone: order.customer.phone, city: order.address.city, line1: order.address.line1, line2: order.address.line2, notes: order.address.notes },
    items,
    cashMinor: order.paymentMethod === COD_METHOD && !shipment.cashCollected ? BigInt(shipment.dueMinor) : 0n,
    currency: order.currency,
    weightGrams: 0,
  };
}

/** Asks the carrier for a waybill for a parcel that has not left, and keeps the waybill, the tracking number and the label on it. */
export async function createWaybill(ctx: OrdersContext, actor: Actor | undefined, orderId: string, shipmentId: string, carrierApp: string): Promise<OrderDetail> {
  const read = await asActor(ctx, actor, 'write_orders', async (tx) => {
    const order = await tx.order(knownOrderId(orderId));
    if (order === undefined) throw new AppError('not_found', 'orders.not_found');
    const shipment = shipmentIn(order, shipmentId);
    if (order.status !== 'confirmed' || !EARLY.includes(shipment.status)) throw new AppError('conflict', 'orders.shipment_transition_refused');
    if (shipment.waybill !== '') throw new AppError('conflict', 'orders.waybill_exists');
    return { storeId: actor?.storeId ?? '', parcel: parcelOf(actor?.storeId ?? '', order, shipment) };
  });
  const made = await (await carrierOf(ctx, read.storeId, carrierApp)).createShipment(read.parcel);
  return asActor(ctx, actor, 'write_orders', async (tx, _who, at) => {
    const order = await tx.lockOrder(knownOrderId(orderId));
    if (order === undefined) throw new AppError('not_found', 'orders.not_found');
    const shipment = shipmentIn(order, shipmentId);
    if (shipment.waybill !== '' && shipment.waybill !== made.waybill) throw new AppError('conflict', 'orders.waybill_exists');
    await tx.saveCarrier(shipmentId, { carrierApp, waybill: made.waybill, labelUrl: made.labelUrl, trackingNumber: made.trackingNumber, courierName: made.courierName });
    const after = await tx.order(order.id);
    if (after === undefined) throw new AppError('internal', 'orders.vanished');
    return detailOf(after, at);
  });
}

/** Cancels the waybill of a parcel that has not left; the parcel is left as it was, without a waybill. */
export async function cancelWaybill(ctx: OrdersContext, actor: Actor | undefined, orderId: string, shipmentId: string): Promise<OrderDetail> {
  const read = await asActor(ctx, actor, 'write_orders', async (tx) => {
    const order = await tx.order(knownOrderId(orderId));
    if (order === undefined) throw new AppError('not_found', 'orders.not_found');
    const shipment = shipmentIn(order, shipmentId);
    if (shipment.waybill === '' || !EARLY.includes(shipment.status)) throw new AppError('conflict', 'orders.waybill_not_cancellable');
    return { waybill: shipment.waybill, app: shipment.carrierApp };
  });
  const storeId = actor?.storeId ?? '';
  const answer = await (await carrierOf(ctx, storeId, read.app)).cancel(storeId, read.waybill);
  if (answer.kind === 'refused') throw new AppError('conflict', 'orders.waybill_refused', { details: { reason: answer.reason } });
  return asActor(ctx, actor, 'write_orders', async (tx, _who, at) => {
    await tx.saveCarrier(shipmentId, { carrierApp: '', waybill: '', labelUrl: '', trackingNumber: '', courierName: '' });
    const after = await tx.order(knownOrderId(orderId));
    if (after === undefined) throw new AppError('not_found', 'orders.not_found');
    return detailOf(after, at);
  });
}

/** Asks the carrier where a parcel stands and applies what it says, as a notification would have (a missed one is found this way). */
export async function refreshTracking(ctx: OrdersContext, actor: Actor | undefined, orderId: string, shipmentId: string): Promise<OrderDetail> {
  const read = await asActor(ctx, actor, 'write_orders', async (tx) => {
    const order = await tx.order(knownOrderId(orderId));
    if (order === undefined) throw new AppError('not_found', 'orders.not_found');
    const shipment = shipmentIn(order, shipmentId);
    if (shipment.waybill === '') throw new AppError('conflict', 'orders.waybill_missing');
    return { waybill: shipment.waybill, app: shipment.carrierApp };
  });
  const storeId = actor?.storeId ?? '';
  const facts = await (await carrierOf(ctx, storeId, read.app)).status(storeId, read.waybill);
  for (const fact of facts) await applyTracking(ctx, storeId, read.app, { eventId: `poll:${read.waybill}:${fact}`, waybill: read.waybill, fact });
  return asActor(ctx, actor, 'read_orders', async (tx, _who, at) => {
    const after = await tx.order(knownOrderId(orderId));
    if (after === undefined) throw new AppError('not_found', 'orders.not_found');
    return detailOf(after, at);
  });
}
