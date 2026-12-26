// A parcel's waybill with a carrier (spec 18.7): made, cancelled, and its tracking read. The call to the carrier is made outside any
// database transaction (a slow carrier holds no lock), with a reference that is the parcel's own, so asking twice makes one waybill.
// The waybill and its label are saved on the parcel; the parcel's state moves only by the parcel's table, never by this file.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { COD_METHOD } from '../domain/payment-methods.ts';
import type { Carrier, CarrierLabel, CarrierParcel } from '../domain/carrier.ts';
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

async function carrierOf(ctx: OrdersContext, storeId: string, app: string, purpose: 'new' | 'settle'): Promise<Carrier> {
  const carrier = await ctx.carriers?.carrierFor(storeId, app, purpose);
  if (carrier === undefined) throw new AppError('conflict', 'orders.carrier_unavailable');
  return carrier;
}

/** What a carrier's own failure (it is down, it refused the keys, it answered nonsense) looks like from here: one code, and nothing the carrier said. */
async function viaCarrier<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('unavailable', 'orders.carrier_failed');
  }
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
  const made = await viaCarrier(async () => (await carrierOf(ctx, read.storeId, carrierApp, 'new')).createShipment(read.parcel));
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
  const answer = await viaCarrier(async () => (await carrierOf(ctx, storeId, read.app, 'settle')).cancel(storeId, read.waybill));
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
    return { waybill: shipment.waybill, app: shipment.carrierApp, pending: shipment.courier.trackingNumber === '' };
  });
  const storeId = actor?.storeId ?? '';
  await followCarrier(ctx, storeId, shipmentId, read);
  return asActor(ctx, actor, 'read_orders', async (tx, _who, at) => {
    const after = await tx.order(knownOrderId(orderId));
    if (after === undefined) throw new AppError('not_found', 'orders.not_found');
    return detailOf(after, at);
  });
}

/**
 * The carrier's side of one parcel: the facts it has are applied as notifications would have been, and a waybill the carrier answered
 * as pending (made asynchronously, no tracking number yet) is completed once the carrier has made it. Shared by the merchant's refresh
 * button and the background sweep.
 */
export async function followCarrier(ctx: OrdersContext, storeId: string, shipmentId: string, parcel: { readonly waybill: string; readonly app: string; readonly pending: boolean }): Promise<void> {
  const carrier = await carrierOf(ctx, storeId, parcel.app, 'settle');
  const facts = await viaCarrier(() => carrier.status(storeId, parcel.waybill));
  for (const fact of facts) await applyTracking(ctx, storeId, parcel.app, { eventId: `poll:${parcel.waybill}:${fact}`, waybill: parcel.waybill, fact });
  if (!parcel.pending || carrier.waybillOf === undefined) return;
  const made = await viaCarrier(() => carrier.waybillOf?.(storeId, parcel.waybill) ?? Promise.resolve(undefined));
  if (made === undefined || made.waybill !== parcel.waybill || made.trackingNumber === '') return;
  const at = ctx.clock.now();
  await ctx.repository.inStore(storeId, { who: { kind: 'system', id: `carrier:${parcel.app}`.slice(0, 80) }, at }, (tx) =>
    tx.saveCarrier(shipmentId, { carrierApp: parcel.app, waybill: made.waybill, labelUrl: made.labelUrl, trackingNumber: made.trackingNumber, courierName: made.courierName }),
  );
}

/** The label of a parcel's waybill as a file, for a carrier whose label is not an address it holds. */
export async function printLabel(ctx: OrdersContext, actor: Actor | undefined, orderId: string, shipmentId: string): Promise<CarrierLabel> {
  const read = await asActor(ctx, actor, 'read_orders', async (tx) => {
    const order = await tx.order(knownOrderId(orderId));
    if (order === undefined) throw new AppError('not_found', 'orders.not_found');
    const shipment = shipmentIn(order, shipmentId);
    if (shipment.waybill === '') throw new AppError('conflict', 'orders.waybill_missing');
    return { waybill: shipment.waybill, app: shipment.carrierApp };
  });
  const storeId = actor?.storeId ?? '';
  const carrier = await carrierOf(ctx, storeId, read.app, 'settle');
  const label = await viaCarrier(() => carrier.label?.(storeId, read.waybill) ?? Promise.resolve(undefined));
  if (label === undefined) throw new AppError('not_found', 'orders.label_unavailable');
  return label;
}
