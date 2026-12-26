// The words of the three machines, for the layer above (http validates a filter against them).
export { FULFILMENT_STATUSES, ORDER_STATUSES, PAYMENT_STATUSES } from '../domain/machines.ts';
export type { OrderAction } from '../domain/machines.ts';
// The words of the parcels and returns (spec 18.7), for the same reason.
export { SHIPMENT_BUTTONS } from '../domain/shipments.ts';
export { DISPOSITIONS } from '../domain/returns.ts';
export { MAX_SETTLEMENT_PARCELS } from '../domain/settlements.ts';
