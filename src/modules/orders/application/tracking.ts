// What a carrier reports about a parcel (spec 18.7). The carrier says a fact; this file checks it against the parcel's own table and
// moves the parcel only by that table, through the same function the merchant's buttons use. A fact that is already true, or that
// would take the parcel back, changes nothing; a fact the table does not allow changes nothing and is written as refused. The same
// notification twice is one notification. Nothing a carrier says moves an order by itself: the order follows its parcels.
import { AppError } from '../../../kernel/errors.ts';
import { FACT_STEPS, type TrackingEvent, type TrackingFact } from '../domain/carrier.ts';
import { SHIPPED, applyShipmentTransition, shipmentTransitionFor, type ShipmentAction, type ShipmentState, type ShipmentStatus } from '../domain/shipments.ts';
import type { OrderView, Who } from '../domain/types.ts';
import type { OrdersContext } from './context.ts';
import { moveParcel } from './shipments.ts';
import type { MoveTransaction } from './ports.ts';

export type TrackingOutcome = 'applied' | 'ignored' | 'refused';

/** The statuses at which a fact is already true, or was true and has been passed: it is not applied again, and never takes a parcel back. */
const BEYOND: Readonly<Record<TrackingFact, readonly ShipmentStatus[]>> = {
  picked_up: [SHIPPED.out_for_delivery, SHIPPED.delivered, SHIPPED.returned_to_merchant, SHIPPED.cancelled],
  out_for_delivery: [SHIPPED.out_for_delivery, SHIPPED.delivered, SHIPPED.returned_to_merchant, SHIPPED.cancelled],
  delivered: [SHIPPED.delivered, SHIPPED.returned_to_merchant, SHIPPED.cancelled],
  failed: [SHIPPED.delivery_failed, SHIPPED.delivered, SHIPPED.returned_to_merchant, SHIPPED.cancelled],
  returned: [SHIPPED.returned_to_merchant, SHIPPED.cancelled],
  cash_collected: [SHIPPED.returned_to_merchant, SHIPPED.cancelled],
};

const SYSTEM = (app: string): Who => ({ kind: 'system', id: `carrier:${app}`.slice(0, 80) });

/** The moves of the table that make a fact true from where the parcel stands, or undefined when the table does not get there. */
function stepsFor(state: ShipmentState, fact: TrackingFact): readonly ShipmentAction[] | undefined {
  const steps: ShipmentAction[] = [];
  let at = state;
  for (const step of FACT_STEPS[fact]) {
    // Being sent again after a failed try is a retry; every other step is its own move.
    const action: ShipmentAction = step === 'ship' && at.status === SHIPPED.delivery_failed ? 'retry' : step;
    if (action === 'collect_cash' && at.cash) continue;
    if (action === 'ship' && (at.status === SHIPPED.out_for_delivery || at.status === SHIPPED.delivered)) continue;
    if (action === 'deliver' && at.status === SHIPPED.delivered) continue;
    if (action === 'fail' && at.status === SHIPPED.delivery_failed) continue;
    const t = shipmentTransitionFor(at, action);
    if (t === undefined) return undefined;
    steps.push(action);
    at = applyShipmentTransition(at, t);
  }
  return steps;
}

async function decide(ctx: Pick<OrdersContext, 'newId'>, tx: MoveTransaction, by: Who, at: Date, order: OrderView, shipmentId: string, fact: TrackingFact): Promise<{ outcome: TrackingOutcome; detail: string }> {
  const shipment = order.shipments.find((s) => s.id === shipmentId);
  if (shipment === undefined) return { outcome: 'ignored', detail: 'shipment_unknown' };
  const state: ShipmentState = { status: shipment.status, attempts: shipment.attempts, cash: shipment.cashCollected };
  if (fact === 'cash_collected' ? state.cash : BEYOND[fact].includes(state.status)) return { outcome: 'ignored', detail: 'already_there' };
  if (order.status !== 'confirmed') return { outcome: 'refused', detail: 'order_not_live' };
  const steps = stepsFor(state, fact);
  if (steps === undefined || steps.length === 0) return { outcome: 'refused', detail: 'not_allowed' };
  try {
    for (const action of steps) await moveParcel(ctx, tx, by, false, at, order.id, shipmentId, { action, reason: `carrier: ${fact}` });
  } catch (error) {
    // The table or the order said no (a refund to tick, a cash order that is not cash on delivery): the carrier's word moves nothing.
    if (error instanceof AppError && (error.kind === 'conflict' || error.kind === 'invalid' || error.kind === 'forbidden')) throw new RefusedByBase(error.code);
    throw error;
  }
  return { outcome: 'applied', detail: '' };
}

class RefusedByBase extends Error {
  readonly refusal: string;
  constructor(refusal: string) {
    super(refusal);
    this.refusal = refusal;
  }
}

/**
 * Takes one tracking event of a carrier app for a store. Answers what became of it. Safe to run again with the same event: the
 * second time finds the first one's outcome and writes nothing.
 */
export async function applyTracking(ctx: OrdersContext, storeId: string, carrierApp: string, event: TrackingEvent): Promise<TrackingOutcome> {
  const at = ctx.clock.now();
  const by = SYSTEM(carrierApp);
  return ctx.repository.inStore(storeId, { who: by, at }, async (tx) => {
    const seen = await tx.carrierEvent(carrierApp, event.eventId);
    if (seen !== undefined) return seen;
    const found = await tx.shipmentByWaybill(carrierApp, event.waybill);
    if (found === undefined) {
      await tx.recordCarrierEvent({ carrierApp, eventId: event.eventId, shipmentId: null, fact: event.fact, outcome: 'ignored', detail: 'waybill_unknown' });
      return 'ignored';
    }
    const order = await tx.lockOrder(found.orderId);
    if (order === undefined) return 'ignored';
    let result: { outcome: TrackingOutcome; detail: string };
    try {
      result = await tx.attempt(() => decide(ctx, tx, by, at, order, found.shipmentId, event.fact));
    } catch (error) {
      if (!(error instanceof RefusedByBase)) throw error;
      result = { outcome: 'refused', detail: error.refusal.slice(0, 200) };
    }
    await tx.recordCarrierEvent({ carrierApp, eventId: event.eventId, shipmentId: found.shipmentId, fact: event.fact, outcome: result.outcome, detail: result.detail });
    return result.outcome;
  });
}

/** Whether a store has parcels with this carrier that are not finished (the apps framework asks before it lets the app be removed). */
export function hasOpenCarrierWork(ctx: OrdersContext, storeId: string, carrierApp: string): Promise<boolean> {
  return ctx.repository.inStore(storeId, { who: SYSTEM(carrierApp), at: ctx.clock.now() }, async (tx) => (await tx.openCarrierParcels(carrierApp)) > 0);
}
