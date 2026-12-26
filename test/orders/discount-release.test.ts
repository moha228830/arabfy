// DSC-7: a discount's use is given back exactly once when its order ends (cancelled, rejected, failed and returned,
// returned after delivery), however many times the release is asked; taking it again for money that came late counts
// once; and the count follows the rows, never drifting from them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCustomersKit, type CustomersKit, type Shop } from '../customers/kit.ts';
import { customerUsed, seedDiscount, usedCount } from '../checkout/discount-kit.ts';

let kit: CustomersKit;
let shop: Shop;
let n = 0;
const phone = (): string => `05170${String(50_000 + (n += 1))}`;
const normal = (local: string): string => '+9665' + local.slice(2);

beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
});
afterAll(async () => {
  await kit.close();
});

const seed = (d: Parameters<typeof seedDiscount>[2]) => seedDiscount(kit.admin, shop.merchant.storeId, d);
const live = async (couponId: string): Promise<number> => (await kit.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM discount_uses WHERE coupon_id = $1 AND released_at IS NULL', [couponId])).rows[0]?.n ?? -1;

describe('DSC-7: giving a use back', () => {
  it('cancel gives it back once, and a second release changes nothing', async () => {
    const id = await seed({ code: 'BACK1', kind: 'fixed', amountMinor: 100n, maxUses: 1, perCustomerLimit: 1 });
    const mine = phone();
    const placed = await kit.place(shop, { phone: mine, coupon: 'BACK1' });
    expect([await usedCount(kit.admin, id), await customerUsed(kit.admin, id, normal(mine))]).toEqual([1, 1]);
    await kit.drive(shop, placed.orderId, [{ action: 'confirm' }, { action: 'cancel' }]);
    expect([await usedCount(kit.admin, id), await customerUsed(kit.admin, id, normal(mine))]).toEqual([0, 0]);
    // The release asked again, by the orders' own path and by hand.
    await kit.admin.query('UPDATE coupon_redemptions SET released_at = now() WHERE order_id = $1', [placed.orderId]);
    await kit.admin.query('UPDATE discount_uses SET released_at = now() WHERE order_id = $1', [placed.orderId]);
    expect([await usedCount(kit.admin, id), await customerUsed(kit.admin, id, normal(mine))]).toEqual([0, 0]);
    // And the use is free for the next order.
    await kit.place(shop, { phone: phone(), coupon: 'BACK1' });
    expect(await usedCount(kit.admin, id)).toBe(1);
  });

  it('a rejected order and a returned one give it back too, and each of two discounts on an order is given back', async () => {
    const a = await seed({ automatic: true, title: 'a', kind: 'percent', percent: '10', combinable: true, maxUses: 10 });
    const b = await seed({ code: 'BACK2', kind: 'fixed', amountMinor: 50n, combinable: true, maxUses: 10 });
    const rejected = await kit.place(shop, { phone: phone(), coupon: 'BACK2' });
    expect([await usedCount(kit.admin, a), await usedCount(kit.admin, b)]).toEqual([1, 1]);
    await kit.drive(shop, rejected.orderId, [{ action: 'reject' }]);
    expect([await usedCount(kit.admin, a), await usedCount(kit.admin, b)]).toEqual([0, 0]);

    const sent = await kit.place(shop, { phone: phone(), coupon: 'BACK2' });
    await kit.drive(shop, sent.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'back' }]);
    expect([await usedCount(kit.admin, a), await usedCount(kit.admin, b)]).toEqual([0, 0]);

    const delivered = await kit.place(shop, { phone: phone(), coupon: 'BACK2' });
    await kit.drive(shop, delivered.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }, { action: 'collect' }]);
    expect([await usedCount(kit.admin, a), await usedCount(kit.admin, b)]).toEqual([1, 1]);
    await kit.drive(shop, delivered.orderId, [{ action: 'return_after', refundedToCustomer: true }]);
    expect([await usedCount(kit.admin, a), await usedCount(kit.admin, b)]).toEqual([0, 0]);
  });

  it('money that came late takes the use again, once, even past the limit', async () => {
    // The automatic discount of the test before would win the tie against this code: switch it off.
    await kit.admin.query('UPDATE coupons SET active = false WHERE store_id = $1 AND automatic', [shop.merchant.storeId]);
    const id = await seed({ code: 'LATE1', kind: 'fixed', amountMinor: 100n, maxUses: 1 });
    const placed = await kit.place(shop, { phone: phone(), coupon: 'LATE1' });
    await kit.drive(shop, placed.orderId, [{ action: 'confirm' }, { action: 'cancel' }]);
    expect(await usedCount(kit.admin, id)).toBe(0);
    // Somebody else took the freed use.
    await kit.place(shop, { phone: phone(), coupon: 'LATE1' });
    expect(await usedCount(kit.admin, id)).toBe(1);
    // The late payment clears the release (the orders' own statement, migration 0068): the count goes past the limit and is true.
    await kit.admin.query('UPDATE coupon_redemptions SET released_at = NULL WHERE order_id = $1 AND released_at IS NOT NULL', [placed.orderId]);
    expect(await usedCount(kit.admin, id)).toBe(2);
    await kit.admin.query('UPDATE coupon_redemptions SET released_at = NULL WHERE order_id = $1 AND released_at IS NOT NULL', [placed.orderId]);
    expect(await usedCount(kit.admin, id)).toBe(2);
    expect(await live(id)).toBe(2);
  });

  it('the count always equals the rows that hold a use', async () => {
    const r = await kit.admin.query<{ drift: number }>(
      `SELECT count(*)::int AS drift FROM coupons c
        WHERE c.store_id = $1 AND c.used_count <> (SELECT count(*) FROM discount_uses u WHERE u.store_id = c.store_id AND u.coupon_id = c.id AND u.released_at IS NULL)`,
      [shop.merchant.storeId],
    );
    expect(r.rows[0]?.drift).toBe(0);
  });
});
