// Shared set-up for the orders tests: a real database, a fixed clock, the stores and
// catalog modules to make a shop with products and stock, the orders service on
// Postgres, and a fake `CheckoutHold` that follows the contract of
// src/modules/checkout/domain/quote.ts exactly (the real one is checkout's, tested there).
// Tests read the tables as a superuser to check what the use cases really did.
import { postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { sql } from 'kysely';
import { OWNER_SCOPES, type Actor, type Scope } from '../../src/kernel/actor.ts';
import type { Tx } from '../../src/kernel/db/index.ts';
import { isCurrencyCode, type CurrencyCode } from '../../src/kernel/money/currencies.ts';
import { AppError } from '../../src/kernel/errors.ts';
import { createOrdersService, type CheckoutHold, type OrdersService, type PlaceOrderInput, type PlacedOrder, type Quote, type QuoteRequest } from '../../src/modules/orders/index.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { createCatalogRig, makeShop, productWithVariants, type CatalogRig, type Shop } from '../catalog/kit.ts';

export { DAY } from '../stores/kit.ts';
export const HOUR_MS = 60 * 60 * 1000;
export const ZONE_ID = '55555555-5555-4555-8555-555555555555';
export const COUPON_ID = '66666666-6666-4666-8666-666666666666';
const DELIVERY_MINOR = 500n;
const COD_FEE_MINOR = 200n;
const COUPON_DISCOUNT_MINOR = 1000n;

export interface FakeHold extends CheckoutHold<Tx> {
  /** How many times orders called each function, by order id: the contract says release works however often, orders should call it once. */
  readonly releaseCalls: Map<string, number>;
  /** Makes the next `priceAndHold` wait, so a second request can arrive while the first is still in its transaction. */
  delayMs: number;
  /** Makes `priceAndHold` refuse like checkout does for a request it cannot price. */
  failWith: AppError | undefined;
}

interface VariantFacts {
  readonly id: string;
  readonly product_id: string;
  readonly price_amount: string;
  readonly sku: string | null;
  readonly vt_ar: string;
  readonly vt_en: string;
  readonly pt_ar: string;
  readonly pt_en: string;
}

async function retake(tx: Tx, storeId: string, orderId: string): Promise<void> {
  // The coupon's use is checkout's own statement, run for real: the payments tests write a redemption and read it back.
  await postgresHoldData(tx, storeId).retakeCoupon(orderId);
  await sql`UPDATE fake_holds SET state = 'held' WHERE store_id = ${storeId} AND order_id = ${orderId} AND state = 'released'`.execute(tx);
}

/** A hold that does what the contract promises: prices at order time, counts a coupon use for the order, gives it back once. */
export function createFakeHold(): FakeHold {
  const releaseCalls = new Map<string, number>();
  const hold: FakeHold = {
    releaseCalls,
    delayMs: 0,
    failWith: undefined,
    on: (tx, storeId) => ({ priceAndHold: (orderId, request) => price(tx, storeId, orderId, request), releaseHold: (orderId) => release(tx, storeId, orderId), retakeCoupon: (orderId) => retake(tx, storeId, orderId) }),
  };
  async function price(tx: Tx, storeId: string, orderId: string, request: QuoteRequest): Promise<Quote> {
      if (hold.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, hold.delayMs));
      if (hold.failWith !== undefined) throw hold.failWith;
      const ids = request.lines.map((l) => l.variantId);
      const found = await sql<VariantFacts>`
        SELECT v.id, v.product_id, v.price_amount::text AS price_amount, v.sku, v.title_ar AS vt_ar, v.title_en AS vt_en, p.title_ar AS pt_ar, p.title_en AS pt_en
          FROM catalog_variants v JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id
         WHERE v.store_id = ${storeId} AND v.id = ANY (${ids}::uuid[])`.execute(tx);
      const byId = new Map(found.rows.map((r) => [r.id, r]));
      const lines = request.lines.map((line) => {
        const v = byId.get(line.variantId);
        if (v === undefined) throw new AppError('invalid', 'checkout.variant_unknown');
        const unit = BigInt(v.price_amount);
        return { variantId: v.id, productId: v.product_id, quantity: line.quantity, unitPriceMinor: unit, lineTotalMinor: unit * BigInt(line.quantity), titleAr: v.pt_ar, titleEn: v.pt_en, variantTitleAr: v.vt_ar, variantTitleEn: v.vt_en, sku: v.sku };
      });
      const subtotal = lines.reduce((sum, l) => sum + l.lineTotalMinor, 0n);
      const coupon = request.couponCode !== undefined;
      if (request.couponCode === 'EXPIRED') throw new AppError('conflict', 'checkout.coupon_expired');
      const discount = coupon ? (COUPON_DISCOUNT_MINOR > subtotal ? subtotal : COUPON_DISCOUNT_MINOR) : 0n;
      const codFee = request.paymentMethod === 'cod' ? COD_FEE_MINOR : 0n;
      if (coupon) {
        await sql`INSERT INTO fake_holds (store_id, order_id, state) VALUES (${storeId}, ${orderId}, 'held')`.execute(tx);
      }
      const zoneRow = await sql<{ name_ar: string; name_en: string; fee_amount: string }>`
        SELECT name_ar, name_en, fee_amount::text AS fee_amount FROM delivery_zones WHERE store_id = ${storeId} AND id = ${request.zoneId}::uuid`.execute(tx);
      const zone = zoneRow.rows[0];
      const deliveryMinor = zone === undefined ? DELIVERY_MINOR : BigInt(zone.fee_amount);
      const cur = await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx);
      return {
        currency: currencyOf(cur.rows[0]?.currency),
        lines,
        subtotalMinor: subtotal,
        discountMinor: discount,
        deliveryMinor,
        codFeeMinor: codFee,
        totalMinor: subtotal - discount + deliveryMinor + codFee,
        zoneId: request.zoneId,
        zoneNameAr: zone?.name_ar ?? 'منطقة',
        zoneNameEn: zone?.name_en ?? 'Zone',
        zoneFeeMinor: deliveryMinor,
        couponId: coupon ? COUPON_ID : null,
        discounts: [],
      };
  }
  async function release(tx: Tx, storeId: string, orderId: string): Promise<void> {
    releaseCalls.set(orderId, (releaseCalls.get(orderId) ?? 0) + 1);
    await sql`UPDATE fake_holds SET state = 'released' WHERE store_id = ${storeId} AND order_id = ${orderId} AND state = 'held'`.execute(tx);
  }
  return hold;
}

export interface OrdersRig {
  readonly catalog: CatalogRig;
  readonly shop: Shop;
  readonly orders: OrdersService;
  readonly hold: FakeHold;
  readonly admin: pg.Pool;
  readonly owner: Actor;
  /** The clock every use case reads. */
  readonly now: () => Date;
  advance(milliseconds: number): void;
}

export async function createOrdersRig(): Promise<OrdersRig> {
  const catalog = await createCatalogRig();
  const td = catalog.stores.td;
  await td.asMigrator(`
    CREATE TABLE fake_holds (store_id uuid NOT NULL, order_id uuid NOT NULL, state text NOT NULL, PRIMARY KEY (store_id, order_id));
    GRANT SELECT, INSERT, UPDATE ON fake_holds TO arabfy_app;
  `);
  const shop = await makeShop(catalog);
  const hold = createFakeHold();
  const clock = catalog.stores.clock;
  const orders = createOrdersService({ repository: createPostgresOrders(td.db, hold, clock), clock });
  return { catalog, shop, orders, hold, admin: td.admin, owner: shop.owner, now: () => clock.now(), advance: (ms) => clock.advance(ms) };
}

export async function closeRig(rig: OrdersRig): Promise<void> {
  await rig.catalog.stores.td.drop();
}

/** A second shop in the same database, with its own owner. */
export async function otherShop(rig: OrdersRig): Promise<Shop> {
  return makeShop(rig.catalog);
}

export function actorWith(shop: Shop, scopes: readonly Scope[], kind: Actor['kind'] = 'staff'): Actor {
  return { kind, id: randomUUID(), storeId: shop.storeId, scopes: new Set(scopes) };
}

export const OWNER_ALL = OWNER_SCOPES;

/** A variant of a new product, priced `price` and holding `stock` units (untracked when `stock` is undefined). */
export async function makeVariant(rig: OrdersRig, options: { stock?: number; shop?: Shop } = {}): Promise<string> {
  const shop = options.shop ?? rig.shop;
  const product = await productWithVariants(rig.catalog, shop, [{ nameEn: 'Size', valuesEn: ['One'] }]);
  const variant = product.variants[0];
  if (variant === undefined) throw new Error('no variant');
  if (options.stock !== undefined) await rig.catalog.catalog.setStock(shop.owner, { variantId: variant.id, available: options.stock });
  return variant.id;
}

export async function stockOf(rig: OrdersRig, variantId: string): Promise<number | undefined> {
  const r = await rig.admin.query<{ available: number }>('SELECT available FROM inventory_levels WHERE variant_id = $1', [variantId]);
  return r.rows[0]?.available;
}

let counter = 0;
function next(): number {
  counter += 1;
  return counter;
}

/** A Saudi mobile no other call of this test run used. */
export function freshPhone(): string {
  return `05${String(10_000_000 + next()).padStart(8, '0')}`;
}

export function normalised(phone: string): string {
  return `+966${phone.slice(1)}`;
}

export function freshIp(): string {
  const n = next();
  return `10.${Math.floor(n / 65_536) % 256}.${Math.floor(n / 256) % 256}.${n % 256}`;
}

export interface PlaceOptions {
  readonly variantId: string;
  readonly quantity?: number;
  readonly phone?: string;
  readonly ip?: string;
  readonly session?: string;
  readonly key?: string;
  readonly method?: 'cod' | 'manual';
  readonly coupon?: string;
  readonly storeId?: string;
  readonly zoneId?: string;
  readonly channel?: string;
  readonly name?: string;
}

export function placeInput(rig: OrdersRig, o: PlaceOptions): PlaceOrderInput {
  return {
    storeId: o.storeId ?? rig.shop.storeId,
    checkoutSession: o.session ?? randomUUID(),
    idempotencyKey: o.key ?? randomUUID(),
    ip: o.ip ?? freshIp(),
    channel: o.channel ?? 'online_store',
    language: 'ar',
    customer: { name: o.name ?? 'سعد', phone: o.phone ?? freshPhone() },
    address: { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' },
    request: { lines: [{ variantId: o.variantId, quantity: o.quantity ?? 1 }], zoneId: o.zoneId ?? ZONE_ID, paymentMethod: o.method ?? 'cod', ...(o.coupon === undefined ? {} : { couponCode: o.coupon }) },
  };
}

export function place(rig: OrdersRig, o: PlaceOptions): Promise<PlacedOrder> {
  return rig.orders.placeOrder(placeInput(rig, o));
}

export interface OrderRow {
  readonly status: string;
  readonly fulfilment_status: string;
  readonly payment_status: string;
  readonly delivery_attempts: number;
  readonly version: number;
  readonly refund_minor: string | null;
  readonly restocked: boolean;
  readonly completed_at: Date | null;
  readonly confirmed_at: Date | null;
  readonly courier_name: string;
  readonly courier_tracking: string;
  readonly total_minor: string;
  readonly number: string;
}

export async function rowOf(rig: OrdersRig, orderId: string): Promise<OrderRow> {
  const r = await rig.admin.query<OrderRow>(
    `SELECT status, fulfilment_status, payment_status, delivery_attempts, version, refund_minor::text AS refund_minor, restocked, completed_at, confirmed_at,
            courier_name, courier_tracking, total_minor::text AS total_minor, number::text AS number FROM orders WHERE id = $1`,
    [orderId],
  );
  const row = r.rows[0];
  if (row === undefined) throw new Error('no such order');
  return row;
}

export async function triple(rig: OrdersRig, orderId: string): Promise<string> {
  const r = await rowOf(rig, orderId);
  return `${r.status}/${r.fulfilment_status}/${r.payment_status}/${String(r.delivery_attempts)}`;
}

export async function countOf(rig: OrdersRig, table: string, where = 'true', params: readonly unknown[] = []): Promise<number> {
  const r = await rig.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, [...params]);
  return Number(r.rows[0]?.n ?? 0);
}

export async function eventTypes(rig: OrdersRig, entityId: string): Promise<string[]> {
  const r = await rig.admin.query<{ type: string }>('SELECT type FROM outbox_events WHERE entity_id = $1 ORDER BY created_at, id', [entityId]);
  return r.rows.map((e) => e.type);
}

export async function perform(rig: OrdersRig, orderId: string, action: Parameters<OrdersService['perform']>[2]): Promise<void> {
  await rig.orders.perform(rig.owner, orderId, action);
}

/** Drives a placed order through actions, as the merchant's buttons would. */
export async function drive(rig: OrdersRig, orderId: string, steps: readonly Parameters<OrdersService['perform']>[2][]): Promise<void> {
  for (const step of steps) await rig.orders.perform(rig.owner, orderId, step);
}

/** A placed, confirmed, delivered and collected cash-on-delivery order: completed. */
export async function completedOrder(rig: OrdersRig, variantId: string, method: 'cod' | 'manual' = 'cod'): Promise<string> {
  const placed = await place(rig, { variantId, method });
  await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }, { action: 'collect' }]);
  return placed.orderId;
}

/** Waits until the other side is waiting on a lock: lets a test line up two writers on one row. */
export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export { makeShop };

function currencyOf(value: string | undefined): CurrencyCode {
  if (value === undefined || !isCurrencyCode(value)) throw new Error('the shop has no currency');
  return value;
}

/** The state of the coupon use the fake counted for an order. */
export async function holdState(rig: OrdersRig, orderId: string): Promise<'held' | 'released' | 'none'> {
  const r = await rig.admin.query<{ state: 'held' | 'released' }>('SELECT state FROM fake_holds WHERE order_id = $1', [orderId]);
  return r.rows[0]?.state ?? 'none';
}
