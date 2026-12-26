// The old order buttons are shortcuts for "every parcel" (spec 18.7): before the order moves by its own table, each shipment it can
// reach moves by the shipment table, and the result must be what the order's table says. If the parcels disagree with the button
// (one is out and another failed, and the button says "delivered"), nothing moves and the merchant is told to use the parcel buttons.
import { AppError } from '../../../kernel/errors.ts';
import { isCollected, type OrderAction, type OrderState } from '../domain/machines.ts';
import { COD_METHOD } from '../domain/payment-methods.ts';
import { MIRRORED, SHIPMENT_BUTTONS, SHIPPED, applyShipmentTransition, deriveFulfilment, mayGoBack, shipmentTransitionFor, type ShipmentAction, type ShipmentFacts } from '../domain/shipments.ts';
import type { OrderView, ShipmentView, Who } from '../domain/types.ts';
import type { ShipmentStore } from './shipment-ports.ts';

const ENDING: readonly OrderAction[] = ['cancel', 'reject', 'expire'];

export async function mirrorOrderAction(
  tx: Pick<ShipmentStore, 'moveShipment'>,
  order: OrderView,
  action: OrderAction,
  next: OrderState,
  courier: { readonly name: string; readonly trackingNumber: string } | null,
  who: Who,
  reason: string,
): Promise<void> {
  const shipAction = MIRRORED[action];
  if (shipAction === undefined) return;
  if ((shipAction === 'collect_cash' || shipAction === 'uncollect_cash') && order.paymentMethod !== COD_METHOD) return;
  const after: ShipmentFacts[] = [];
  for (const shipment of order.shipments) {
    const state = { status: shipment.status, attempts: shipment.attempts, cash: shipment.cashCollected };
    const transition = shipmentTransitionFor(state, shipAction);
    if (transition === undefined) {
      after.push(shipment);
      continue;
    }
    const moved = applyShipmentTransition(state, transition);
    await tx.moveShipment({
      shipmentId: shipment.id,
      who,
      action: shipAction,
      reason,
      status: moved.status,
      attempts: moved.attempts,
      cash: moved.cash,
      courier: shipAction === 'ship' || shipAction === 'retry' ? courier : null,
    });
    after.push({ status: moved.status, attempts: moved.attempts });
  }
  if (ENDING.includes(action)) return;
  const derived = deriveFulfilment(after);
  if (derived.fulfilment !== next.fulfilment || derived.attempts !== next.attempts) {
    throw new AppError('conflict', 'orders.use_shipment_buttons', { details: { action, shipments: order.shipments.map((s: ShipmentView) => ({ number: s.number, status: s.status })) } });
  }
}

/** True when every parcel that stayed with the order is delivered and its cash is in (a cash-on-delivery order is then collected). */
export function allCashIn(shipments: readonly ShipmentView[]): boolean {
  const staying = shipments.filter((s) => s.status !== SHIPPED.cancelled && s.status !== SHIPPED.returned_to_merchant);
  return staying.length > 0 && staying.every((s) => s.status === SHIPPED.delivered && s.cashCollected);
}

/** What one parcel may do now, by the same rules `performShipment` applies. */
export function shipmentActionsOf(order: OrderView, shipment: ShipmentView, late: boolean): readonly ShipmentAction[] {
  const live = order.status === 'confirmed' || order.status === 'completed';
  if (!live) return [];
  const index = order.shipments.findIndex((s) => s.id === shipment.id);
  return SHIPMENT_BUTTONS.filter((action) => {
    const transition = shipmentTransitionFor({ status: shipment.status, attempts: shipment.attempts, cash: shipment.cashCollected }, action);
    if (transition === undefined) return false;
    if (order.status === 'completed' && !transition.correction) return false;
    if (transition.correction && late) return false;
    if (transition.cash !== 'keep' && order.paymentMethod !== COD_METHOD) return false;
    if (action === 'uncollect_cash' && isCollected(order.paymentStatus)) return false;
    if (action === 'back' && !mayGoBack(order.shipments, index)) return false;
    return true;
  });
}
