// The loyalty programme against the whole program (spec 18.14). No shopper can sign in yet (م28), so redemption is
// driven through the order with a verified shopper the test stands in for.
import { recordMarketingConsent } from '../../src/modules/customers/infra/consent-sql.ts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemClock } from '../../src/kernel/clock.ts';
import { checkoutTenders } from '../../src/compose/rewards.ts';
import { createCheckoutHold, createCheckoutPages, type VerifiedShopper } from '../../src/modules/checkout/index.ts';
import { postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { createOrdersService } from '../../src/modules/orders/index.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { createPostgresSessions } from '../../src/modules/checkout/infra/postgres-sessions.ts';
import { createLoyaltyService } from '../../src/modules/loyalty/index.ts';
import { createPostgresLoyalty } from '../../src/modules/loyalty/infra/postgres-loyalty.ts';
import { act, boot, complete, nextShopper, one, ownerOf, place, settled, view, type Rig } from '../marketing/kit.ts';

let rig: Rig;
let customerId: string;
const PHONE = '0508880001';
// One point per riyal, a point worth 10 halalas, at most half the goods.
const SETTINGS = { enabled: true, earnRate: '1', pointValueMinor: '10', minRedeemPoints: '0', maxSharePercent: 50, expiryMonths: null, welcomePoints: '0', returnWindowDays: 0 };

beforeAll(async () => {
  rig = await boot();
  await rig.m.loyalty.saveSettings(rig.owner, SETTINGS);
  const first = await place(rig, { phone: PHONE });
  customerId = (await one<{ customer_id: string }>(rig, 'SELECT customer_id FROM orders WHERE id = $1', [first.orderId])).customer_id;
  await act(rig, first.orderId, 'cancel').catch(() => act(rig, first.orderId, 'reject'));
}, 120_000);
afterAll(async () => {
  await rig.stop();
});

const points = () => rig.m.loyalty.customer(rig.owner, customerId);
const balance = async (): Promise<{ available: string; pending: string }> => {
  await settled(rig);
  const { available, pending } = await points();
  return { available, pending };
};
const consistent = async (): Promise<void> => {
  const bad = await rig.p.td.admin.query(
    `SELECT a.customer_id FROM loyalty_accounts a
      WHERE a.available <> (SELECT coalesce(sum(points), 0) FROM loyalty_ledger l WHERE l.store_id = a.store_id AND l.customer_id = a.customer_id AND l.bucket = 'available')
         OR a.pending <> (SELECT coalesce(sum(points), 0) FROM loyalty_ledger l WHERE l.store_id = a.store_id AND l.customer_id = a.customer_id AND l.bucket = 'pending')`,
  );
  expect(bad.rows).toEqual([]);
};

describe('earning (LOY-2, LOY-3)', () => {
  it('is pending from the order and available once it is completed, on the goods only', async () => {
    const order = await place(rig, { phone: PHONE });
    // 45.00 of goods; the delivery of 10.00 earns nothing.
    expect(await balance()).toEqual({ available: '0', pending: '45' });
    await complete(rig, order.orderId);
    expect(await balance()).toEqual({ available: '45', pending: '0' });
    await rig.m.loyalty.reconcile(rig.shop.storeId, order.orderId);
    expect(await balance()).toEqual({ available: '45', pending: '0' });
    // LOY-4: a return takes back what that order earned.
    await act(rig, order.orderId, 'return_after');
    expect(await balance()).toEqual({ available: '0', pending: '0' });
    await consistent();
  });

  it('LOY-3: waits for the return window', async () => {
    await rig.m.loyalty.saveSettings(rig.owner, { ...SETTINGS, returnWindowDays: 7 });
    try {
      const order = await place(rig, { phone: PHONE });
      await complete(rig, order.orderId);
      expect(await balance()).toEqual({ available: '0', pending: '45' });
      const later = createLoyaltyService({ repository: createPostgresLoyalty(rig.p.td.db), clock: { now: () => new Date(Date.now() + 8 * 86_400_000) } });
      await later.runDue();
      expect(await balance()).toEqual({ available: '45', pending: '0' });
    } finally {
      await rig.m.loyalty.saveSettings(rig.owner, SETTINGS);
    }
  });
});

const have = async (n: bigint): Promise<void> => {
  const current = BigInt((await points()).available);
  if (current !== n) await rig.m.loyalty.adjust(rig.owner, customerId, { points: String(n - current), reason: 'for the test' });
};

const submit = async (shoppers: VerifiedShopper | undefined) => {
  // Orders of its own on the same database object, so the page's transaction is the one the order joins.
  const orders = createOrdersService({ repository: createPostgresOrders(rig.p.td.db, createCheckoutHold({ data: postgresHoldData, clock: systemClock, tenders: checkoutTenders }), systemClock), clock: systemClock });
  const pages = createCheckoutPages({ sessions: createPostgresSessions(rig.p.td.db, recordMarketingConsent, checkoutTenders), stores: { resolve: (s) => rig.p.td.db.resolveStore(s) }, orders, clock: systemClock, ...(shoppers === undefined ? {} : { shoppers }) });
  const added = await rig.p.send({ host: rig.shop.host, path: '/cart/add', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `id=${rig.shop.variantId}&quantity=1` });
  const cartToken = /__Host-cart=([^;]+)/u.exec(String(added.headers['set-cookie']))?.[1] ?? '';
  const token = (await pages.start({ subdomain: rig.shop.subdomain, cartToken }))?.token ?? '';
  const open = await pages.open(token);
  const who = nextShopper();
  return pages.place({ token, idempotencyKey: open.formKey || randomUUID(), ip: who.ip, language: 'ar', form: { name: 'مشترٍ', phone: who.phone, email: '', city: 'Riyadh', line1: 'Test 1', line2: '', notes: '', zoneId: rig.shop.zoneId, methodId: '', pickupId: '', slotId: '', method: 'cod', coupon: '', redeemPoints: '100', seenTotal: '' } });
};

describe('spending (LOY-5, LOY-6, LOY-7)', () => {

  it('is a discount within the share of the goods, and comes back when the order is cancelled', async () => {
    await have(1000n);
    const order = await place(rig, { phone: PHONE, redeem: { customerId, points: 1000n } });
    // Half of 45.00 is 22.50: 225 points.
    expect((await view(rig, order.orderId)).discountMinor).toBe('2250');
    expect(order.totalMinor).toBe('3250');
    expect((await balance()).available).toBe('775');
    await act(rig, order.orderId, 'cancel').catch(() => act(rig, order.orderId, 'reject'));
    expect((await balance()).available).toBe('1000');
    await consistent();
  });

  it('LOY-6: two orders racing one balance never spend more than it holds', async () => {
    await have(225n);
    const results = await Promise.allSettled([0, 1, 2, 3].map(() => place(rig, { redeem: { customerId, points: 225n } })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await balance()).available).toBe('0');
    await consistent();
  });

  it('LOY-7: at the checkout it is refused without a verified shopper, and works with one', async () => {
    await have(100n);
    await expect(submit(undefined)).rejects.toMatchObject({ code: 'loyalty.not_verified' });
    expect((await balance()).available).toBe('100');
    const placed = await submit({ verified: () => Promise.resolve({ customerId }) });
    expect(placed.order.totalMinor).toBe('4500');
    expect((await balance()).available).toBe('0');
  });
});

describe('the merchant and the jobs (LOY-8, LOY-9, LOY-10)', () => {
  it('adjusts with a reason, never below zero, and lists the top balances', async () => {
    await expect(rig.m.loyalty.adjust(rig.owner, customerId, { points: '5', reason: ' ' })).rejects.toMatchObject({ code: 'loyalty.reason_required' });
    await expect(rig.m.loyalty.adjust(rig.owner, customerId, { points: '-999999', reason: 'x' })).rejects.toMatchObject({ code: 'loyalty.balance_too_low' });
    await rig.m.loyalty.adjust(rig.owner, customerId, { points: '70', reason: 'goodwill' });
    expect((await rig.m.loyalty.top(rig.owner))[0]).toMatchObject({ customerId });
    const other = await rig.p.shop();
    await expect(rig.m.loyalty.customer(ownerOf(other), customerId)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(rig.m.loyalty.saveSettings({ ...rig.owner, scopes: new Set(['read_marketing'] as const) }, SETTINGS)).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('LOY-9: expires points past their date once', async () => {
    await rig.m.loyalty.saveSettings(rig.owner, { ...SETTINGS, expiryMonths: 1 });
    try {
      const order = await place(rig, { phone: PHONE });
      await complete(rig, order.orderId);
      const before = BigInt((await balance()).available);
      const later = createLoyaltyService({ repository: createPostgresLoyalty(rig.p.td.db), clock: { now: () => new Date(Date.now() + 40 * 86_400_000) } });
      await later.runDue();
      expect(BigInt((await balance()).available)).toBe(before - 45n);
      await later.runDue();
      expect(BigInt((await balance()).available)).toBe(before - 45n);
      await consistent();
    } finally {
      await rig.m.loyalty.saveSettings(rig.owner, SETTINGS);
    }
  });

  it('LOY-10: says on the cart page what the order would earn, only while the programme is on', async () => {
    const cartPage = async (): Promise<string> => {
      const added = await rig.p.send({ host: rig.shop.host, path: '/cart/add', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `id=${rig.shop.variantId}&quantity=1` });
      const cookie = /__Host-cart=[^;]+/u.exec(String(added.headers['set-cookie']))?.[0] ?? '';
      return (await rig.p.send({ host: rig.shop.host, path: '/cart', headers: { cookie } })).body;
    };
    expect(await cartPage()).toContain('ستكسب 45 نقطة');
    await rig.m.loyalty.saveSettings(rig.owner, { ...SETTINGS, enabled: false });
    expect(await cartPage()).not.toContain('ستكسب');
    await rig.m.loyalty.saveSettings(rig.owner, SETTINGS);
  });
});

describe('erasing a shopper (LOY-11)', () => {
  it('takes the reasons written about them out of the points ledger', async () => {
    await rig.m.loyalty.adjust(rig.owner, customerId, { points: '1', reason: 'called about her order' });
    await rig.p.app.orders.eraseShopper(rig.owner, { phone: PHONE });
    const { n } = await one<{ n: string }>(rig, "SELECT count(*)::text AS n FROM loyalty_ledger WHERE customer_id = $1 AND reason <> ''", [customerId]);
    expect(n).toBe('0');
  });
});
