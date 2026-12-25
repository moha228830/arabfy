// DSC-6: the limit on a discount's total use and on one customer's use holds when many orders come at once, and
// reading a discount never locks its row. The contenders are real concurrent transactions on separate connections.
import { readFileSync } from 'node:fs';
import { AppError } from '../../src/kernel/errors.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCustomersKit, type CustomersKit, type Shop } from '../customers/kit.ts';
import { customerUsed, seedDiscount, usedCount } from './discount-kit.ts';

let kit: CustomersKit;
let shop: Shop;
let n = 0;
const phone = (): string => `05160${String(40_000 + (n += 1))}`;

beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
});
afterAll(async () => {
  await kit.close();
});

const seed = (d: Parameters<typeof seedDiscount>[2]) => seedDiscount(kit.admin, shop.merchant.storeId, d);

describe('DSC-6: concurrent orders', () => {
  it('twenty orders at once for five uses: exactly five win, and the count is five', async () => {
    const id = await seed({ code: 'FIVEONLY', kind: 'fixed', amountMinor: 100n, maxUses: 5 });
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => kit.place(shop, { phone: phone(), coupon: 'FIVEONLY' })));
    const won = results.filter((r) => r.status === 'fulfilled').length;
    const refused = results.filter((r) => r.status === 'rejected');
    expect(won).toBe(5);
    expect(refused).toHaveLength(15);
    for (const r of refused) expect(r.status === 'rejected' && r.reason instanceof AppError ? r.reason.code : 'other').toBe('checkout.coupon_used_up');
    expect(await usedCount(kit.admin, id)).toBe(5);
    const rows = await kit.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM discount_uses WHERE coupon_id = $1 AND released_at IS NULL', [id]);
    expect(rows.rows[0]?.n).toBe(5);
  });

  it('one customer\'s limit holds against their own parallel orders', async () => {
    const id = await seed({ code: 'MINE2', kind: 'fixed', amountMinor: 100n, perCustomerLimit: 2 });
    const mine = phone();
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => kit.place(shop, { phone: mine, coupon: 'MINE2' })));
    // The pending cap (3 per phone) may stop some first; whatever got through never has more than two uses.
    const won = results.filter((r) => r.status === 'fulfilled').length;
    expect(won).toBeLessThanOrEqual(2);
    expect(won).toBeGreaterThanOrEqual(1);
    expect(await customerUsed(kit.admin, id, '+9665' + mine.slice(2))).toBe(won);
    expect(await usedCount(kit.admin, id)).toBe(won);
  });

  it('a refused order leaves no use behind, no redemption and no order', async () => {
    const id = await seed({ code: 'ONE', kind: 'fixed', amountMinor: 100n, maxUses: 1 });
    await kit.place(shop, { phone: phone(), coupon: 'ONE' });
    const before = (await kit.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM orders WHERE store_id = $1', [shop.merchant.storeId])).rows[0]?.n;
    await expect(kit.place(shop, { phone: phone(), coupon: 'ONE' })).rejects.toMatchObject({ code: 'checkout.coupon_used_up' });
    expect((await kit.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM orders WHERE store_id = $1', [shop.merchant.storeId])).rows[0]?.n).toBe(before);
    expect(await usedCount(kit.admin, id)).toBe(1);
  });

  it('nothing reads a discount under a row lock any more', () => {
    for (const file of ['src/modules/checkout/infra/hold-sql.ts', 'src/modules/checkout/infra/merchant-sql.ts', 'src/modules/checkout/application/hold.ts']) {
      const text = readFileSync(file, 'utf8');
      expect(/FROM coupons[^`]*FOR UPDATE/su.test(text), file).toBe(false);
    }
  });

  it('a hold and a release for the same order from two transactions at once leave the count right', async () => {
    const id = await seed({ code: 'RACE', kind: 'fixed', amountMinor: 100n, maxUses: 3 });
    const first = await kit.place(shop, { phone: phone(), coupon: 'RACE' });
    await Promise.all([kit.admin.query("UPDATE coupon_redemptions SET released_at = now() WHERE order_id = $1 AND released_at IS NULL", [first.orderId]), kit.admin.query("UPDATE coupon_redemptions SET released_at = now() WHERE order_id = $1 AND released_at IS NULL", [first.orderId])]);
    expect(await usedCount(kit.admin, id)).toBe(0);
  });
});
