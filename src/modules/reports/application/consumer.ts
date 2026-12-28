// The outbox consumer that keeps the aggregates (spec 18.10). It reads nothing from the event but ids: for every order an
// event is about, it counts that order again from the raw tables and applies the difference, inside the event's own
// transaction. So a redelivery adds nothing, and an event that arrives before another changes nothing.
import type { ConsumerContext, DeliveredEvent, EventConsumer } from '../../../kernel/events/index.ts';

export const REPORT_EVENT_TYPES = [
  'order.created',
  'order.confirmed',
  'order.status_changed',
  'order.cancelled',
  'order.line_added',
  'payment.captured',
  'payment.corrected',
  'refund.recorded',
  'return.completed',
  'invoice.issued',
  'credit_note.issued',
  'shipment.changed',
  'settlement.recorded',
] as const;

export interface OrderCounter {
  /** Counts these orders in the event's transaction. */
  count(context: ConsumerContext, orderIds: readonly string[]): Promise<void>;
  /** The orders of these parcels. */
  ordersOfShipments(context: ConsumerContext, shipmentIds: readonly string[]): Promise<readonly string[]>;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** The order an event names, if it names one. */
export function orderOf(event: DeliveredEvent): string | undefined {
  return event.entityType === 'order' ? event.entityId : text(event.payload['orderId']);
}

export function createReportConsumer(counter: OrderCounter): EventConsumer {
  return {
    name: 'reports',
    types: REPORT_EVENT_TYPES,
    delivery: 'every',
    async handle(context) {
      const order = orderOf(context.event);
      if (order !== undefined) {
        await counter.count(context, [order]);
        return;
      }
      const parcels = context.event.payload['itemIds'];
      if (Array.isArray(parcels)) await counter.count(context, await counter.ordersOfShipments(context, parcels.filter((p): p is string => typeof p === 'string')));
    },
  };
}
