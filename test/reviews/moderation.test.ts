// REV-3, REV-7 (spec 18.15): held or published by the store's setting, the word list and links always hold, one reply, and
// the rating follows hiding, deleting and erasing a shopper's data.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshPhone } from '../orders/kit.ts';
import { startReviews, type Bought, type ReviewsKit, type Shop } from './kit.ts';

let kit: ReviewsKit;
let shop: Shop;

beforeAll(async () => {
  kit = await startReviews();
});
afterAll(async () => {
  await kit.close();
});

const rating = async (): Promise<{ review_count: number; average: string } | undefined> =>
  kit.pages.rig.inTransaction(shop, async (tx) => (await sql<{ review_count: number; average: string }>`SELECT review_count, average FROM pub_product_ratings WHERE store_id = ${shop.storeId}`.execute(tx)).rows[0]);

async function reviewed(stars: string, body = '', phone = freshPhone()): Promise<Bought & { readonly id: string; readonly status: string; readonly phone: string }> {
  const bought = await kit.buy(shop, { phone });
  await kit.deliver(shop, bought.orderId);
  await kit.send(await kit.linkPath(shop, bought.orderId), { line: bought.lineId, rating: stars, body });
  const [row] = await kit.query<{ id: string; status: string }>('SELECT id, status FROM product_reviews WHERE order_id = $1', [bought.orderId]);
  return { ...bought, id: row?.id ?? '', status: row?.status ?? '', phone };
}

describe('REV-3: moderation', () => {
  it('holds by default, publishes at once when the store says so, and always holds a listed word or a link', async () => {
    shop = await kit.pages.shop();
    expect((await reviewed('5', 'ممتاز')).status).toBe('pending');
    await kit.m27b.reviews.saveSettings(shop.owner, { publishMode: 'auto', invites: true, blockedWords: ['سيئ', 'scam'] });
    expect((await reviewed('5', 'ممتاز')).status).toBe('approved');
    expect((await reviewed('1', 'منتج سيّئ جدًا')).status).toBe('pending');
    expect((await reviewed('1', 'what a SCAM')).status).toBe('pending');
    expect((await reviewed('5', 'see http://x.example/a')).status).toBe('pending');
    expect((await reviewed('5', 'visit my-shop.com')).status).toBe('pending');
  });

  it('takes one public reply, never a second', async () => {
    shop = await kit.pages.shop();
    const made = await reviewed('4');
    await kit.m27b.reviews.reply(shop.owner, made.id, 'شكرًا لك');
    await expect(kit.m27b.reviews.reply(shop.owner, made.id, 'ثانية')).rejects.toMatchObject({ code: 'reviews.reply_once' });
    expect((await kit.query('SELECT reply FROM product_reviews WHERE id = $1', [made.id]))[0]).toEqual({ reply: 'شكرًا لك' });
  });

  it('another store’s review is not found', async () => {
    shop = await kit.pages.shop();
    const made = await reviewed('4');
    const other = await kit.pages.shop();
    await expect(kit.m27b.reviews.approve(other.owner, made.id)).rejects.toMatchObject({ code: 'reviews.not_found' });
    expect((await kit.m27b.reviews.list(other.owner, {})).total).toBe(0);
  });
});

describe('REV-7: the rating follows', () => {
  it('counts only approved reviews, to one decimal, and drops hidden, deleted and erased ones', async () => {
    shop = await kit.pages.shop();
    const five = await reviewed('5');
    const four = await reviewed('4');
    const two = await reviewed('2');
    expect(await rating()).toBeUndefined();
    for (const r of [five, four, two]) await kit.m27b.reviews.approve(shop.owner, r.id);
    expect(await rating()).toEqual({ review_count: 3, average: '3.7' });

    await kit.m27b.reviews.hide(shop.owner, two.id);
    expect(await rating()).toEqual({ review_count: 2, average: '4.5' });

    await kit.m27b.reviews.remove(shop.owner, four.id);
    expect(await rating()).toEqual({ review_count: 1, average: '5.0' });
    expect((await kit.query('SELECT title, body, author, status FROM product_reviews WHERE id = $1', [four.id]))[0]).toEqual({ title: '', body: '', author: '', status: 'deleted' });
    // The line stays used: the buyer cannot write it again.
    expect((await kit.send(await kit.linkPath(shop, four.orderId), { line: four.lineId })).statusCode).toBe(409);

    await kit.pages.orders.eraseShopper(shop.owner, { phone: five.phone });
    expect(await rating()).toBeUndefined();
    expect(await kit.query('SELECT 1 FROM product_reviews WHERE id = $1', [five.id])).toEqual([]);
  });
});
