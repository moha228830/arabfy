// Shared set-up for the payment-hold tests: the orders rig (a real database, a fixed clock, a shop with stock, a fake
// checkout hold that counts a coupon use per order), the payments service on Postgres, and the fake card provider.
import { randomUUID } from 'node:crypto';
import { createPostgresPayments } from '../../src/modules/payments/infra/postgres-payments.ts';
import { createFakeCardProvider, type FakeCardProvider, type FakeNotification } from '../../src/modules/payments/infra/fake-card-provider.ts';
import { createPaymentsService, type InboundHandoff, type PaymentStarted, type PaymentsService, type StoreProviders } from '../../src/modules/payments/index.ts';
import { translate } from '../../src/modules/orders/infra/errors.ts';
import { ordersTransactionOn } from '../../src/modules/orders/infra/postgres-orders.ts';
import { BUILTIN_PROVIDERS } from '../../src/modules/payments/infra/builtin-providers.ts';
import { ZONE_ID, createOrdersRig, freshIp, freshPhone, type OrdersRig } from '../orders/kit.ts';

export * from '../orders/kit.ts';

export interface PaymentsRig extends OrdersRig {
  readonly payments: PaymentsService;
  readonly provider: FakeCardProvider;
}

export async function createPaymentsRig(options: { holdMinutes?: number; providers?: 'builtin'; storeProviders?: StoreProviders; inbound?: InboundHandoff } = {}): Promise<PaymentsRig> {
  const rig = await createOrdersRig();
  const provider = createFakeCardProvider();
  const td = rig.catalog.stores.td;
  const clock = rig.catalog.stores.clock;
  const repository = createPostgresPayments(td.db, { on: (tx, storeId, context) => ordersTransactionOn(tx, storeId, context, rig.hold, clock), translate });
  const payments = createPaymentsService({
    repository,
    providers: options.providers === 'builtin' ? BUILTIN_PROVIDERS : [...BUILTIN_PROVIDERS, provider],
    clock,
    ...(options.storeProviders === undefined ? {} : { storeProviders: options.storeProviders }),
    ...(options.inbound === undefined ? {} : { inbound: options.inbound }),
    ...(options.holdMinutes === undefined ? {} : { holdMinutes: options.holdMinutes }),
  });
  return Object.assign(rig, { payments, provider });
}

export interface StartOptions {
  readonly variantId: string;
  readonly quantity?: number;
  readonly phone?: string;
  readonly ip?: string;
  readonly session?: string;
  readonly key?: string;
  readonly coupon?: string;
}

export function startInput(rig: PaymentsRig, o: StartOptions): Parameters<PaymentsService['startPayment']>[0] {
  return {
    storeId: rig.shop.storeId,
    checkoutSession: o.session ?? randomUUID(),
    idempotencyKey: o.key ?? randomUUID(),
    ip: o.ip ?? freshIp(),
    channel: 'online_store',
    language: 'ar',
    customer: { name: 'سعد', phone: o.phone ?? freshPhone() },
    address: { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' },
    request: { lines: [{ variantId: o.variantId, quantity: o.quantity ?? 1 }], zoneId: ZONE_ID, paymentMethod: 'card', ...(o.coupon === undefined ? {} : { couponCode: o.coupon }) },
    returnUrl: 'https://checkout.example.test/back',
  };
}

export interface Started {
  readonly orderId: string;
  readonly providerRef: string;
  readonly totalMinor: bigint;
  readonly currency: string;
  readonly result: PaymentStarted;
}

/** Starts a card payment and reads back what the hold says it is waiting for. */
export async function startCard(rig: PaymentsRig, o: StartOptions): Promise<Started> {
  const result = await rig.payments.startPayment(startInput(rig, o));
  const hold = await holdRow(rig, result.orderId);
  return { orderId: result.orderId, providerRef: hold.provider_ref ?? '', totalMinor: BigInt(hold.amount_minor), currency: hold.currency, result };
}

export interface HoldRow {
  readonly status: string;
  readonly provider_ref: string | null;
  readonly amount_minor: string;
  readonly currency: string;
  readonly expires_at: Date;
  readonly created_at: Date;
  readonly settled_at: Date | null;
  readonly reason: string;
}

export async function holdRow(rig: OrdersRig, orderId: string): Promise<HoldRow> {
  const r = await rig.admin.query<HoldRow>(
    'SELECT status, provider_ref, amount_minor::text AS amount_minor, currency, expires_at, created_at, settled_at, reason FROM payment_holds WHERE id = $1',
    [orderId],
  );
  const row = r.rows[0];
  if (row === undefined) throw new Error('no such hold');
  return row;
}

export async function hasOrder(rig: OrdersRig, orderId: string): Promise<boolean> {
  const r = await rig.admin.query('SELECT 1 FROM orders WHERE id = $1', [orderId]);
  return r.rows.length > 0;
}

export async function movements(rig: OrdersRig, orderId: string, reason: string): Promise<number> {
  const r = await rig.admin.query<{ n: string }>('SELECT count(*) AS n FROM inventory_movements WHERE order_id = $1 AND reason = $2', [orderId, reason]);
  return Number(r.rows[0]?.n ?? 0);
}

export async function auditActions(rig: OrdersRig, orderId: string): Promise<string[]> {
  const r = await rig.admin.query<{ action: string }>('SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY created_at, id', [orderId]);
  return r.rows.map((row) => row.action);
}

/** Delivers a signed notification to the payments service, as the provider's server would. */
export function deliver(rig: PaymentsRig, event: FakeNotification, storeId: string = rig.shop.storeId): Promise<void> {
  const { body, headers } = rig.provider.notification(event);
  return rig.payments.receiveNotification({ storeId, method: 'card', body, headers });
}

let events = 0;
export function eventId(): string {
  events += 1;
  return `evt_${String(events).padStart(6, '0')}`;
}

export function captured(started: Started, eventKey: string = eventId()): Extract<FakeNotification, { type: 'captured' }> {
  return { type: 'captured', eventId: eventKey, providerRef: started.providerRef, orderId: started.orderId, amountMinor: started.totalMinor.toString(), currency: started.currency };
}

export function failed(started: Started, reason = 'declined'): FakeNotification {
  return { type: 'failed', eventId: eventId(), providerRef: started.providerRef, orderId: started.orderId, reason };
}

export const MINUTE_MS = 60_000;
