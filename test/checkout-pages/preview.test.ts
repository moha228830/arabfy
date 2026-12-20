// What the shopper sees is what they pay (spec 10.1, 10.2): the preview button shows the server's quote for the
// chosen zone, method and coupon without placing anything; placing recomputes the same quote; a total the browser
// says it saw is compared with the server's and never charged.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { heldUses, seedCoupon } from '../checkout/kit.ts';
import { CHECKOUT_HOST, formFor, keyOf, seenTotalOf, startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;
let shop: Shop;

beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

async function open(target: Shop, quantity = 1): Promise<{ readonly path: string; readonly key: string }> {
  const path = await kit.checkout(target, await kit.cart(target, quantity));
  return { path, key: keyOf((await kit.get(CHECKOUT_HOST, path)).body) };
}

async function lastTotal(target: Shop): Promise<string> {
  const r = await kit.rig.catalog.stores.td.admin.query<{ total_minor: string }>('SELECT total_minor::text FROM orders WHERE store_id = $1 ORDER BY number DESC LIMIT 1', [target.storeId]);
  return r.rows[0]?.total_minor ?? '';
}

const preview = (path: string, fields: Record<string, string>): ReturnType<Pages['post']> => kit.post(CHECKOUT_HOST, path, { ...fields, intent: 'preview' });

describe('the preview button', () => {
  it('shows the quote with the coupon, places nothing, holds nothing, and keeps what was typed', async () => {
    const couponId = await seedCoupon(kit.rig, shop, { code: 'TEN', kind: 'percent', percent: '10' });
    const { path, key } = await open(shop, 2);
    const before = await kit.orderCount(shop);
    const reply = await preview(path, formFor(shop, key, { coupon: 'ten', name: 'منى' }));
    expect(reply.statusCode).toBe(200);
    // 90.00 - 9.00 + 10.00 delivery
    expect(reply.body).toContain('91.00');
    expect(seenTotalOf(reply.body)).toBe('9100');
    expect(reply.body).toContain('value="منى"');
    expect(reply.body).toContain('value="ten"');
    expect(await kit.orderCount(shop)).toBe(before);
    expect(await heldUses(kit.rig, couponId)).toBe(0);
    // The session is still open and unchanged.
    const again = await kit.get(CHECKOUT_HOST, path);
    expect(again.statusCode).toBe(200);
    expect(keyOf(again.body)).toBe(key);
  });

  it('says why a coupon is refused, next to the coupon, and shows the totals without it', async () => {
    const { path, key } = await open(shop, 2);
    const reply = await preview(path, formFor(shop, key, { coupon: 'NOPE' }));
    expect(reply.statusCode).toBe(200);
    expect(reply.body).toContain('كود الخصم غير صحيح');
    expect(seenTotalOf(reply.body)).toBe('10000');
  });

  it('is refused from another site, like the submit', async () => {
    const { path, key } = await open(shop);
    const reply = await kit.post(CHECKOUT_HOST, path, { ...formFor(shop, key), intent: 'preview' }, { headers: { 'sec-fetch-site': 'cross-site' } });
    expect(reply.statusCode).toBe(403);
  });
});

describe('the total on the preview is the total of the order', () => {
  interface Case {
    readonly name: string;
    readonly shopOptions?: { readonly freeThreshold?: bigint };
    readonly cod?: bigint;
    readonly coupon?: { readonly code: string; readonly kind: 'percent' | 'fixed'; readonly percent?: string; readonly amountMinor?: bigint };
    readonly method?: 'cod' | 'manual';
    readonly expected: string;
  }
  // The product costs 45.00; the zone's fee is 10.00; two units are bought.
  const cases: readonly Case[] = [
    { name: 'a percent coupon', coupon: { code: 'P10', kind: 'percent', percent: '10' }, expected: '9100' },
    { name: 'a fixed coupon above the subtotal', coupon: { code: 'BIG', kind: 'fixed', amountMinor: 50_000n }, expected: '1000' },
    { name: 'free delivery that the discount takes away', shopOptions: { freeThreshold: 9000n }, coupon: { code: 'P10', kind: 'percent', percent: '10' }, expected: '9100' },
    { name: 'free delivery with no coupon', shopOptions: { freeThreshold: 9000n }, expected: '9000' },
    { name: 'the cash on delivery fee on', cod: 500n, expected: '10500' },
    { name: 'the cash on delivery fee on, paid manually', cod: 500n, method: 'manual', expected: '10000' },
    { name: 'the cash on delivery fee off', cod: 0n, expected: '10000' },
  ];
  for (const c of cases) {
    it(`for ${c.name}`, async () => {
      const target = await kit.shop({ manual: 'حوّل المبلغ', ...c.shopOptions });
      if (c.cod !== undefined) await kit.rig.setCodFee(target, c.cod > 0n, c.cod);
      if (c.coupon !== undefined) await seedCoupon(kit.rig, target, c.coupon);
      const { path, key } = await open(target, 2);
      const fields = formFor(target, key, { payment_method: c.method ?? 'cod', ...(c.coupon === undefined ? {} : { coupon: c.coupon.code }) });
      const shown = seenTotalOf((await preview(path, fields)).body);
      expect(shown).toBe(c.expected);
      const placed = await kit.post(CHECKOUT_HOST, path, { ...fields, seen_total: shown });
      expect(placed.statusCode).toBe(303);
      expect(await lastTotal(target)).toBe(shown);
    });
  }
});

describe('the total the browser says it saw', () => {
  it('stops the order when the server price moved since the preview, shows the new total with a notice, and charges the new price after review', async () => {
    const target = await kit.shop();
    const { path, key } = await open(target, 2);
    const fields = formFor(target, key);
    const shown = seenTotalOf((await preview(path, fields)).body);
    expect(shown).toBe('10000');
    await kit.rig.setPrice(target, target.variant, 5000n);
    const before = await kit.orderCount(target);
    const stopped = await kit.post(CHECKOUT_HOST, path, { ...fields, seen_total: shown });
    expect(stopped.statusCode).toBe(409);
    expect(stopped.body).toContain('تغيّر الإجمالي');
    expect(seenTotalOf(stopped.body)).toBe('11000');
    expect(await kit.orderCount(target)).toBe(before);
    const reviewed = await kit.post(CHECKOUT_HOST, path, { ...fields, seen_total: seenTotalOf(stopped.body) });
    expect(reviewed.statusCode).toBe(303);
    expect(await lastTotal(target)).toBe('11000');
  });

  it('never changes what is charged: a forged total makes no order, and a total that matches is not what is read for the amount', async () => {
    const target = await kit.shop();
    const { path, key } = await open(target, 2);
    const forged = await kit.post(CHECKOUT_HOST, path, { ...formFor(target, key), seen_total: '1' });
    expect(forged.statusCode).toBe(409);
    expect(await kit.orderCount(target)).toBe(0);
    const placed = await kit.post(CHECKOUT_HOST, path, { ...formFor(target, key), seen_total: seenTotalOf(forged.body), total: '1', price: '1' });
    expect(placed.statusCode).toBe(303);
    expect(await lastTotal(target)).toBe('10000');
  });

  it('places as before when the browser sends no total', async () => {
    const target = await kit.shop();
    const { path, key } = await open(target);
    expect((await kit.post(CHECKOUT_HOST, path, formFor(target, key))).statusCode).toBe(303);
  });
});
