// The topics a webhook may subscribe to (spec 18.12): each is an outbox event, the resource a delivery shows, and the read
// scope that resource needs.
import type { Scope } from '../../../kernel/actor.ts';

export type ResourceType = 'order' | 'payments' | 'returns' | 'product' | 'inventory';

export interface Topic {
  readonly name: string;
  readonly scope: Scope;
  readonly resource: ResourceType;
  /** Where the resource's id is in the event: its entity, or a field of its payload. */
  readonly idFrom: 'entity' | 'orderId' | 'variantId';
}

export const TOPICS: readonly Topic[] = [
  { name: 'order.created', scope: 'read_orders', resource: 'order', idFrom: 'entity' },
  { name: 'order.status_changed', scope: 'read_orders', resource: 'order', idFrom: 'entity' },
  { name: 'order.cancelled', scope: 'read_orders', resource: 'order', idFrom: 'entity' },
  { name: 'payment.captured', scope: 'read_orders', resource: 'payments', idFrom: 'orderId' },
  { name: 'refund.recorded', scope: 'read_orders', resource: 'payments', idFrom: 'orderId' },
  { name: 'return.completed', scope: 'read_orders', resource: 'returns', idFrom: 'orderId' },
  { name: 'shipment.changed', scope: 'read_orders', resource: 'order', idFrom: 'orderId' },
  { name: 'product.changed', scope: 'read_products', resource: 'product', idFrom: 'entity' },
  { name: 'inventory.low', scope: 'read_inventory', resource: 'inventory', idFrom: 'variantId' },
];

export const TOPIC_NAMES: readonly string[] = TOPICS.map((t) => t.name);

/** The delivery the «send a test» button makes; no subscription and no resource. */
export const TEST_TOPIC = 'webhook.test';

export function topicOf(name: string): Topic | undefined {
  return TOPICS.find((t) => t.name === name);
}
