// What the developers screen offers (spec 18.12): the permissions a key may hold, by resource, and the webhook topics.
// test/developers/panel-lists.test.ts holds both to the server's own lists.
export const KEY_RESOURCES = [
  { name: 'products', write: true },
  { name: 'inventory', write: true },
  { name: 'content', write: true },
  { name: 'themes', write: true },
  { name: 'orders', write: true },
  { name: 'customers', write: true },
  { name: 'settings', write: true },
  { name: 'traffic', write: true },
  { name: 'reports', write: false },
  { name: 'marketing', write: true },
] as const;

export const WEBHOOK_TOPICS = [
  'order.created',
  'order.status_changed',
  'order.cancelled',
  'payment.captured',
  'refund.recorded',
  'return.completed',
  'shipment.changed',
  'product.changed',
  'inventory.low',
] as const;
