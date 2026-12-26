// Shared set-up for the shipping tests (spec 18.7): a real database, the real checkout (rates, pickup, slots), the real orders module
// with the real hold, a shop with a zone and products, and helpers that place an order the way the storefront does.
import { randomUUID } from 'node:crypto';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import type { CurrencyCode } from '../../src/kernel/money/currencies.ts';
import { createCheckoutHold } from '../../src/modules/checkout/index.ts';
import { postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { createOrdersService, type OrdersService, type PlaceOrderInput, type PlacedOrder } from '../../src/modules/orders/index.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { createCheckoutRig, makeVariant, seedZone, type CheckoutRig, type CheckoutShop, type MadeVariant } from '../checkout/kit.ts';
import { freshIp, freshPhone } from '../orders/kit.ts';

export interface ShippingRig {
  readonly rig: CheckoutRig;
  readonly shop: CheckoutShop;
  readonly orders: OrdersService;
  readonly staff: Actor;
  readonly zoneId: string;
  /** Runs SQL as the superuser, for what a test checks or sets up directly. */
  sql<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<readonly T[]>;
  /** A product with one variant, published, with stock; the weight is set on the variant when given. */
  variant(options?: { readonly priceMinor?: bigint; readonly stock?: number; readonly weightGrams?: number }): Promise<MadeVariant>;
  place(options: PlaceOptions): Promise<PlacedOrder>;
  /** Confirms the order as the merchant does. */
  confirm(orderId: string): Promise<void>;
  close(): Promise<void>;
}

export interface PlaceOptions {
  readonly lines: readonly { readonly variantId: string; readonly quantity: number }[];
  readonly method?: 'cod' | 'manual';
  readonly zoneId?: string;
  readonly request?: Partial<PlaceOrderInput['request']>;
  readonly address?: PlaceOrderInput['address'];
  /** The shopper's phone, when the shop's country is not the default one. */
  readonly phone?: string;
}

export async function createShippingRig(currency?: CurrencyCode): Promise<ShippingRig> {
  const rig = await createCheckoutRig();
  const shop = await rig.newShop(currency);
  const zoneId = await seedZone(rig, shop, { feeMinor: 500n, nameEn: 'Riyadh' });
  const td = rig.catalog.stores.td;
  // Manual payment is offered once the store wrote its instructions.
  await td.admin.query("INSERT INTO order_settings (store_id, manual_payment_instructions) VALUES ($1, 'Transfer to the account') ON CONFLICT (store_id) DO UPDATE SET manual_payment_instructions = EXCLUDED.manual_payment_instructions", [shop.storeId]);
  const orders = createOrdersService({ repository: createPostgresOrders(td.db, createCheckoutHold({ data: postgresHoldData, clock: rig.clock }), rig.clock), clock: rig.clock });
  const staff: Actor = { kind: 'staff', id: randomUUID(), storeId: shop.storeId, scopes: new Set(OWNER_SCOPES) };
  const self: ShippingRig = {
    rig,
    shop,
    orders,
    staff,
    zoneId,
    async sql(text, values = []) {
      return (await td.admin.query(text, [...values])).rows;
    },
    async variant(options = {}) {
      const made = await makeVariant(rig, shop, { priceMinor: options.priceMinor ?? 1000n, stock: options.stock ?? 100 });
      if (options.weightGrams !== undefined) await td.admin.query('UPDATE catalog_variants SET weight_grams = $2 WHERE id = $1', [made.variantId, options.weightGrams]);
      return made;
    },
    place(options) {
      const input: PlaceOrderInput = {
        storeId: shop.storeId,
        checkoutSession: randomUUID(),
        idempotencyKey: randomUUID(),
        ip: freshIp(),
        channel: 'online_store',
        language: 'ar',
        customer: { name: 'سعد', phone: options.phone ?? freshPhone() },
        address: options.address ?? { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' },
        request: { lines: options.lines, zoneId: options.zoneId ?? zoneId, paymentMethod: options.method ?? 'cod', ...options.request },
      };
      return orders.placeOrder(input);
    },
    async confirm(orderId) {
      await orders.perform(staff, orderId, { action: 'confirm' });
    },
    close: () => rig.close(),
  };
  return self;
}

export interface DeliveredOrder {
  readonly orderId: string;
  readonly total: bigint;
  readonly lineIds: readonly string[];
  readonly variantIds: readonly string[];
}

/**
 * An order placed with these lines (price and quantity each), a discount written into it when asked (the way a coupon would have
 * made it), confirmed, delivered and collected: completed, with its parcel delivered.
 */
export async function deliveredOrder(
  t: ShippingRig,
  spec: { readonly lines: readonly { readonly priceMinor: bigint; readonly quantity: number }[]; readonly discountMinor?: bigint; readonly method?: 'cod' | 'manual'; readonly stop?: 'delivered' },
): Promise<DeliveredOrder> {
  const made = [];
  for (const line of spec.lines) made.push(await t.variant({ priceMinor: line.priceMinor, stock: 50 }));
  const placed = await t.place({ lines: made.map((m, i) => ({ variantId: m.variantId, quantity: spec.lines[i]?.quantity ?? 1 })), method: spec.method ?? 'cod' });
  if (spec.discountMinor !== undefined) {
    const client = await t.rig.catalog.stores.td.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL session_replication_role = 'replica'");
      await client.query('UPDATE orders SET discount_minor = $2, total_minor = total_minor - $2 WHERE id = $1', [placed.orderId, spec.discountMinor.toString()]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  }
  await t.confirm(placed.orderId);
  if (spec.method === 'manual') await t.orders.perform(t.staff, placed.orderId, { action: 'collect' });
  await t.orders.perform(t.staff, placed.orderId, { action: 'ship' });
  await t.orders.perform(t.staff, placed.orderId, { action: 'deliver' });
  if (spec.stop !== 'delivered' && spec.method !== 'manual') await t.orders.perform(t.staff, placed.orderId, { action: 'collect' });
  const detail = await t.orders.getOrder(t.staff, placed.orderId);
  return { orderId: placed.orderId, total: BigInt(detail.totalMinor), lineIds: detail.lines.map((l) => l.id), variantIds: made.map((m) => m.variantId) };
}
