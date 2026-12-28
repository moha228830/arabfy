// ORD-31: placing an order is named steps, each a function on the part of the transaction it uses and each
// tried here on its own, with fakes and no database. Then the steps are run in the order the spec fixes,
// inside the one transaction, and no use case reaches the driver's raw transaction.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { NewEvent } from '../../src/kernel/events/envelope.ts';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { paymentMethodRule } from '../../src/modules/orders/domain/payment-methods.ts';
import type { OrderView, PlacedOrder } from '../../src/modules/orders/domain/types.ts';
import { DEFAULT_SETTINGS } from '../../src/modules/orders/domain/types.ts';
import type { Quote, QuoteRequest } from '../../src/modules/orders/application/checkout.ts';
import { contextOf } from '../../src/modules/orders/application/context.ts';
import { placeOrder } from '../../src/modules/orders/application/place.ts';
import {
  MAX_ORDERS_PER_DEVICE_PER_HOUR,
  MAX_ORDERS_PER_IP_PER_HOUR,
  MAX_PENDING_PER_PHONE,
  announceCreated,
  assertQuote,
  autoConfirm,
  checkCaps,
  checkNotBlocked,
  claimKey,
  finishKey,
  insertOrder,
  priceAndHold,
  reserveStock,
  type Placement,
} from '../../src/modules/orders/application/place-steps.ts';
import type { NewOrder, OrdersRepository, OrdersTransaction } from '../../src/modules/orders/application/ports.ts';
import { listFilesRecursive } from '../support/list-files.ts';

const AT = new Date('2030-01-01T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const ORDER = '0aaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ZONE = '0bbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const VARIANT = '0ccccccc-cccc-4ccc-8ccc-cccccccccccc';

const request: QuoteRequest = { lines: [{ variantId: VARIANT, quantity: 2 }], zoneId: ZONE, paymentMethod: 'cod' };

const placement: Placement = {
  storeId: '0ddddddd-dddd-4ddd-8ddd-dddddddddddd',
  orderId: ORDER,
  trackingToken: 'token-1',
  at: AT,
  session: 'session-1',
  key: 'key-1',
  channel: 'online_store',
  language: 'ar',
  ip: '10.0.0.1',
  customer: { name: 'سعد', phone: '+966500000001', email: '' },
  address: { city: 'الرياض', line1: 'شارع 1' },
  request,
};

const quote: Quote = {
  currency: 'SAR',
  lines: [{ variantId: VARIANT, productId: 'p1', quantity: 2, unitPriceMinor: 4500n, lineTotalMinor: 9000n, titleAr: 'قميص', titleEn: 'Shirt', variantTitleAr: '', variantTitleEn: '', sku: null }],
  subtotalMinor: 9000n,
  discountMinor: 0n,
  deliveryMinor: 1000n,
  codFeeMinor: 0n,
  totalMinor: 10000n,
  zoneId: ZONE,
  zoneNameAr: 'الرياض',
  zoneNameEn: 'Riyadh',
  zoneFeeMinor: 1000n,
  couponId: null,
  discounts: [],
};

const settings = { ...DEFAULT_SETTINGS, lineQuantityCap: 10, confirmTimeoutHours: 24 };

function view(over: Partial<OrderView> = {}): OrderView {
  return {
    id: ORDER, number: 1001, channel: 'online_store', status: 'pending_confirmation', fulfilmentStatus: 'unfulfilled', paymentStatus: 'pending', paymentMethod: 'cod', deliveryAttempts: 0,
    currency: 'SAR', subtotalMinor: '9000', discountMinor: '0', deliveryMinor: '1000', codFeeMinor: '0', totalMinor: '10000', zoneId: ZONE, zoneName: { ar: 'الرياض', en: 'Riyadh' }, zoneFeeMinor: '1000', delivery: { mode: 'delivery', method: { ar: '', en: '' }, rateKind: 'fixed', pickup: null, slot: null },
    paymentMethodName: paymentMethodRule('cod').name, couponId: null, customer: { name: 'سعد', phone: '+966500000001', email: '' }, language: 'ar',
    address: { city: 'الرياض', line1: 'شارع 1', line2: '', notes: '' }, courier: { name: '', trackingNumber: '' }, lines: [], shipments: [], confirmDeadline: AT, confirmedAt: null, completedAt: null,
    refund: null, restocked: false, returnOutcome: null, version: 1, createdAt: AT, updatedAt: AT, phoneReturns: 0, ...over,
  };
}

const nope = (name: string) => (): never => {
  throw new Error(`the step asked for ${name}, which it should not`);
};

/** A transaction whose every member fails the test when it is called, but those the test gives. */
function transaction(over: Partial<OrdersTransaction> = {}): OrdersTransaction {
  return {
    currency: nope('currency'), settings: nope('settings'), saveSettings: nope('saveSettings'),
    claimKey: nope('claimKey'), finishKey: nope('finishKey'), lockShopper: nope('lockShopper'), pendingFor: nope('pendingFor'), placedTimes: nope('placedTimes'), isBlocked: nope('isBlocked'), phoneReturns: nope('phoneReturns'),
    reserve: nope('reserve'), release: nope('release'),
    priceAndHold: nope('priceAndHold'), releaseHold: nope('releaseHold'), retakeCoupon: nope('retakeCoupon'),
    giftOutstanding: nope('giftOutstanding'),
    nextNumber: nope('nextNumber'), insertOrder: nope('insertOrder'), lockOrder: nope('lockOrder'), order: nope('order'), moveOrder: nope('moveOrder'), recordReturn: nope('recordReturn'),
    shipmentsOf: nope('shipmentsOf'), moveShipment: nope('moveShipment'), insertShipment: nope('insertShipment'), setRedraft: nope('setRedraft'), carrierEvent: nope('carrierEvent'), openCarrierParcels: nope('openCarrierParcels'), recordCarrierEvent: nope('recordCarrierEvent'), attempt: nope('attempt'), returnsOf: nope('returnsOf'), insertReturn: nope('insertReturn'), decideReturn: nope('decideReturn'), receiveReturn: nope('receiveReturn'), setShipmentLine: nope('setShipmentLine'), saveCarrier: nope('saveCarrier'), shipmentByWaybill: nope('shipmentByWaybill'), claimCarrierPoll: nope('claimCarrierPoll'),
    settlementCandidates: nope('settlementCandidates'), settlementsRecorded: nope('settlementsRecorded'), insertSettlement: nope('insertSettlement'),
    orders: nope('orders'), history: nope('history'), collectionList: nope('collectionList'),
    blocked: nope('blocked'), block: nope('block'), unblock: nope('unblock'),
    eraseShopper: nope('eraseShopper'), track: nope('track'),
    announce: nope('announce'),
    appendLedger: nope('appendLedger'), ledgerEntries: nope('ledgerEntries'), ledgerKeyOrder: nope('ledgerKeyOrder'),
    addRefund: nope('addRefund'), refundsOf: nope('refundsOf'), restockLine: nope('restockLine'),
    ...over,
  };
}

/** The guards, answering what they are told and writing down what they were asked. */
function guards(answers: { pending?: number; placed?: readonly Date[]; blocked?: boolean; returns?: number } = {}): { readonly tx: OrdersTransaction; readonly asked: string[] } {
  const asked: string[] = [];
  const note = <T>(name: string, value: T): Promise<T> => {
    asked.push(name);
    return Promise.resolve(value);
  };
  const tx = transaction({
    settings: () => note('settings', settings),
    lockShopper: () => note('lockShopper', undefined),
    pendingFor: () => note('pendingFor', answers.pending ?? 0),
    placedTimes: (_ip, phone) => note(phone === undefined ? 'placedTimes:ip' : 'placedTimes:device', answers.placed ?? []),
    isBlocked: () => note('isBlocked', answers.blocked ?? false),
    phoneReturns: () => note('phoneReturns', answers.returns ?? 0),
  });
  return { tx, asked };
}

const refusal = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    return error instanceof Error && 'code' in error ? String(error.code) : 'other';
  }
  return 'accepted';
};

describe('ORD-31: each step of placing an order', () => {
  it('claimKey asks for the row of the session and key, valid for a day', async () => {
    const seen: unknown[] = [];
    await claimKey({ claimKey: (input) => (seen.push(input), Promise.resolve({ kind: 'fresh' as const })) }, placement, 'hash-1');
    expect(seen).toEqual([{ session: 'session-1', key: 'key-1', hash: 'hash-1', expiresAt: new Date(AT.getTime() + 24 * HOUR) }]);
  });

  it('checkCaps takes the shopper\'s turn, then counts, and answers the settings it read', async () => {
    const { tx, asked } = guards();
    expect(await checkCaps(tx, placement)).toBe(settings);
    expect(asked).toEqual(['settings', 'lockShopper', 'pendingFor', 'placedTimes:device', 'placedTimes:ip']);
  });

  it('checkCaps refuses a number with too many orders waiting', async () => {
    expect(await refusal(() => checkCaps(guards({ pending: MAX_PENDING_PER_PHONE }).tx, placement))).toBe('orders.phone_pending_cap');
  });

  it('checkCaps refuses a device past its hourly cap, and says how long until a place is free', async () => {
    const placed = Array.from({ length: MAX_ORDERS_PER_DEVICE_PER_HOUR }, (_, i) => new Date(AT.getTime() - 50 * 60 * 1000 + i * 1000));
    await expect(checkCaps(guards({ placed }).tx, placement)).rejects.toMatchObject({ code: 'orders.ip_cap', details: { retryAfterSeconds: 600 } });
    expect(MAX_ORDERS_PER_IP_PER_HOUR).toBeGreaterThan(MAX_ORDERS_PER_DEVICE_PER_HOUR);
  });

  it('checkCaps refuses a line over the merchant\'s quantity cap', async () => {
    const over = { ...placement, request: { ...request, lines: [{ variantId: VARIANT, quantity: 11 }] } };
    await expect(checkCaps(guards().tx, over)).rejects.toMatchObject({ code: 'orders.quantity_cap', details: { cap: 10 } });
  });

  it('checkNotBlocked refuses a blocked number and lets the others by', async () => {
    expect(await refusal(() => checkNotBlocked(guards({ blocked: true }).tx, '+966500000001'))).toBe('orders.phone_blocked');
    expect(await refusal(() => checkNotBlocked(guards().tx, '+966500000001'))).toBe('accepted');
  });

  it('reserveStock reserves the variants it was asked for, with their quantities', async () => {
    const seen: unknown[] = [];
    await reserveStock({ reserve: (input) => (seen.push(input), Promise.resolve()) }, placement);
    expect(seen).toEqual([{ orderId: ORDER, variantIds: [VARIANT], quantities: [2] }]);
  });

  it('priceAndHold asks checkout for the order and checks what comes back', async () => {
    const asked: unknown[] = [];
    const hold = { priceAndHold: (orderId: string, req: QuoteRequest) => (asked.push([orderId, req]), Promise.resolve(quote)), releaseHold: () => Promise.resolve(), retakeCoupon: () => Promise.resolve() };
    expect(await priceAndHold(hold, placement, 'SAR')).toBe(quote);
    // An order placed on the storefront is the shopper's own: checkout holds it to what the store offers.
    expect(asked).toEqual([[ORDER, { ...request, shopper: true, customerPhone: placement.customer.phone }]]);
    const lying = { ...hold, priceAndHold: () => Promise.resolve({ ...quote, totalMinor: 1n }) };
    expect(await refusal(() => priceAndHold(lying, placement, 'SAR'))).toBe('orders.quote_invalid');
  });

  it('assertQuote refuses a quote that is not what was asked, or that kept no zone', () => {
    const wanted = request.lines;
    expect(() => assertQuote(quote, wanted, 'SAR')).not.toThrow();
    const bad: readonly Quote[] = [
      { ...quote, lines: [{ ...quote.lines[0]!, quantity: 3 }] },
      { ...quote, subtotalMinor: 1n },
      { ...quote, zoneId: 'not-a-uuid' },
      { ...quote, zoneNameAr: '', zoneNameEn: '' },
      { ...quote, zoneFeeMinor: -1n },
    ];
    for (const q of bad) expect(() => assertQuote(q, wanted, 'SAR')).toThrow(expect.objectContaining({ code: 'orders.quote_invalid' }));
    expect(() => assertQuote(quote, wanted, 'USD')).toThrow();
  });

  it('insertOrder takes the number, then writes the order with its snapshot and a deadline from the settings', async () => {
    const written: NewOrder[] = [];
    const number = await insertOrder({ nextNumber: () => Promise.resolve(1042), insertOrder: (order) => (written.push(order), Promise.resolve()) }, { newId: () => 'line-id' }, placement, quote, settings);
    expect(number).toBe(1042);
    expect(written[0]).toMatchObject({
      id: ORDER,
      number: 1042,
      paymentMethod: 'cod',
      paymentMethodName: paymentMethodRule('cod').name,
      phone: '+966500000001',
      trackingToken: 'token-1',
      confirmDeadline: new Date(AT.getTime() + 24 * HOUR),
      lineIds: ['line-id'],
    });
    expect(written[0]?.quote).toBe(quote);
  });

  it('announceCreated writes the created event of this order', async () => {
    const events: NewEvent[] = [];
    await announceCreated({ announce: (event) => (events.push(event), Promise.resolve()) }, placement, quote);
    expect(events).toEqual([{ type: 'order.created', entityType: 'order', entityId: ORDER, entityVersion: 1, payload: { channel: 'online_store', itemCount: 1, total: 10000 } }]);
  });

  it('autoConfirm does nothing when the merchant did not ask for it, or the number has had a return', async () => {
    const moves: string[] = [];
    const tx = transaction({ phoneReturns: () => Promise.resolve(1), order: () => Promise.resolve(view()), moveOrder: () => (moves.push('move'), Promise.resolve()) });
    await autoConfirm({ newId: () => 'x' }, tx, placement, settings);
    await autoConfirm({ newId: () => 'x' }, tx, placement, { ...settings, autoConfirm: true });
    expect(moves).toEqual([]);
  });

  it('autoConfirm confirms the order, by the system, when it is asked for and the number is clean', async () => {
    const moves: { action: string; who: unknown }[] = [];
    const events: string[] = [];
    let current = view();
    const tx = transaction({
      phoneReturns: () => Promise.resolve(0),
      order: () => Promise.resolve(current),
      moveOrder: (move) => (moves.push({ action: move.action, who: move.who }), (current = view({ status: 'confirmed', version: 2 })), Promise.resolve()),
      announce: (event) => (events.push(event.type), Promise.resolve()),
    });
    await autoConfirm({ newId: () => 'x' }, tx, placement, { ...settings, autoConfirm: true });
    expect(moves).toEqual([{ action: 'confirm', who: { kind: 'system', id: 'auto_confirm' } }]);
    expect(events).toEqual(['order.status_changed', 'order.confirmed']);
  });

  it('finishKey answers the order as it stands, with the instructions for a manual payment, and keeps the answer under the key', async () => {
    const kept: PlacedOrder[] = [];
    const tx = transaction({ order: () => Promise.resolve(view({ paymentMethod: 'manual' })), finishKey: (_s, _k, _id, response) => (kept.push(response), Promise.resolve()) });
    const answer = await finishKey(tx, placement, { ...settings, manualPaymentInstructions: 'حوّل إلى الحساب', manualPaymentInstructionsEn: 'Transfer' });
    expect(answer).toMatchObject({ orderId: ORDER, number: 1001, trackingToken: 'token-1', totalMinor: '10000', paymentInstructions: 'حوّل إلى الحساب' });
    expect(kept).toEqual([answer]);
    const cash = await finishKey(transaction({ order: () => Promise.resolve(view()), finishKey: () => Promise.resolve() }), placement, settings);
    expect(cash.paymentInstructions).toBeNull();
  });
});

describe('ORD-31: the steps run in the spec\'s order, in one transaction', () => {
  it('claims, checks, reserves, prices, writes, announces and answers, once, inside a single inStore', async () => {
    const calls: string[] = [];
    const note = <T>(name: string, value: T) => (): Promise<T> => (calls.push(name), Promise.resolve(value));
    const tx = transaction({
      currency: note('currency', 'SAR' as const),
      claimKey: note('claimKey', { kind: 'fresh' as const }),
      settings: note('settings', settings),
      lockShopper: note('lockShopper', undefined),
      pendingFor: note('pendingFor', 0),
      placedTimes: note('placedTimes', [] as readonly Date[]),
      isBlocked: note('isBlocked', false),
      reserve: note('reserve', undefined),
      priceAndHold: note('priceAndHold', quote),
      nextNumber: note('nextNumber', 1001),
      insertOrder: note('insertOrder', undefined),
      announce: note('announce', undefined),
      order: note('order', view()),
      finishKey: note('finishKey', undefined),
    });
    let opened = 0;
    const repository: OrdersRepository = {
      inStore: (_store, _context, fn) => (opened++, fn(tx)),
      dueOrders: () => Promise.resolve([]),
      dueCarrierPolls: () => Promise.resolve([]),
    };
    const ctx = contextOf({ repository, clock: createFixedClock(AT) });
    const placed = await placeOrder(ctx, { storeId: placement.storeId, checkoutSession: 'session-1', idempotencyKey: 'key-1', ip: '10.0.0.1', channel: 'online_store', language: 'ar', customer: { name: 'سعد', phone: '0500000001' }, address: { city: 'الرياض', line1: 'شارع 1' }, request: { ...request, zoneId: ZONE } });
    expect(opened).toBe(1);
    expect(calls).toEqual([
      'currency', 'claimKey', 'settings', 'lockShopper', 'pendingFor', 'placedTimes', 'placedTimes', 'isBlocked', 'reserve', 'priceAndHold', 'nextNumber', 'insertOrder', 'announce', 'order', 'finishKey',
    ]);
    expect(placed.orderId.length).toBeGreaterThan(0);
  });
});

describe('ORD-31: no use case reaches the driver\'s raw transaction', () => {
  // The files that still do, from before: this list does not grow, and the orders and checkout modules are not on it.
  const BEFORE: readonly string[] = ['modules/notifications/application/ports.ts'];
  const RAW = /import[^;]*\bTx\b[^;]*from\s+['"][^'"]*kernel\/db[^'"]*['"]|\.tx\.tx\b/u;

  it('has no `.tx.tx` and no import of the driver\'s Tx in any module\'s application layer, but the listed few', async () => {
    const root = fileURLToPath(new URL('../../src/', import.meta.url));
    const files = (await listFilesRecursive(`${root}modules`)).filter((f) => /\/application\/.*\.ts$/u.test(f.replaceAll('\\', '/')));
    const offenders: string[] = [];
    for (const file of files) if (RAW.test(await readFile(file, 'utf8'))) offenders.push(file.replaceAll('\\', '/').slice(root.length));
    expect(offenders.filter((f) => !BEFORE.includes(f))).toEqual([]);
    expect(offenders.some((f) => f.startsWith('modules/orders/') || f.startsWith('modules/checkout/'))).toBe(false);
  });

  it('gives each port few members: the orders transaction is made of small ports by concern', async () => {
    const text = await readFile(fileURLToPath(new URL('../../src/modules/orders/application/ports.ts', import.meta.url)), 'utf8');
    for (const block of text.matchAll(/export interface (\w+) \{([\s\S]*?)\n\}/gu)) {
      const members = (block[2] ?? '').split('\n').filter((line) => /^ {2}\w+\(/u.test(line)).length;
      if (!['OrdersRepository'].includes(block[1] ?? '')) expect(members, block[1]).toBeLessThanOrEqual(8);
    }
  });
});
