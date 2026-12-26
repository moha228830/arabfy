// Shared set-up for the shipping tests (spec 18.7): a real database, the real checkout (rates, pickup, slots), the real orders module
// with the real hold, a shop with a zone and products, and helpers that place an order the way the storefront does.
import { randomUUID } from 'node:crypto';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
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
}

export async function createShippingRig(): Promise<ShippingRig> {
  const rig = await createCheckoutRig();
  const shop = await rig.newShop();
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
        customer: { name: 'سعد', phone: freshPhone() },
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
