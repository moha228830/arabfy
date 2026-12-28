// REV-1, REV-2 (spec 18.15): only the buyer of a delivered order reviews, one review a line, through a signed link that ends;
// every bad link answers the same, and submissions are limited.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startReviews, newId, type ReviewsKit, type Shop } from './kit.ts';

let kit: ReviewsKit;
let shop: Shop;

beforeAll(async () => {
  kit = await startReviews();
  shop = await kit.pages.shop();
});
afterAll(async () => {
  await kit.close();
});

const reviewsOf = (orderId: string): Promise<{ rating: number; author: string; status: string }[]> => kit.query('SELECT rating, author, status FROM product_reviews WHERE order_id = $1', [orderId]);

describe('REV-1: who may review', () => {
  it('gives no link to an order that was not delivered, and takes one review of each delivered line', async () => {
    const bought = await kit.buy(shop, { name: 'سعد العتيبي' });
    expect(await kit.m27b.reviews.linkFor(shop.storeId, shop.subdomain, bought.orderId)).toBeUndefined();
    await kit.deliver(shop, bought.orderId);
    const path = await kit.linkPath(shop, bought.orderId);
    expect((await kit.get(path)).statusCode).toBe(200);

    expect((await kit.send(path, { line: bought.lineId, rating: '4', body: 'جيد' })).statusCode).toBe(200);
    expect((await kit.send(path, { line: bought.lineId, rating: '2' })).statusCode).toBe(200);
    // One row for the line, holding the second writing; the name is the first name and the last initial.
    expect(await reviewsOf(bought.orderId)).toEqual([{ rating: 2, author: 'سعد ع.', status: 'pending' }]);
  });

  it('refuses a line of another order, and a rating outside one to five', async () => {
    const mine = await kit.buy(shop);
    const theirs = await kit.buy(shop);
    await kit.deliver(shop, mine.orderId);
    await kit.deliver(shop, theirs.orderId);
    const path = await kit.linkPath(shop, mine.orderId);
    expect((await kit.send(path, { line: theirs.lineId })).statusCode).toBe(404);
    expect((await kit.send(path, { line: mine.lineId, rating: '6' })).statusCode).toBe(400);
    expect(await reviewsOf(theirs.orderId)).toEqual([]);
    expect(await reviewsOf(mine.orderId)).toEqual([]);
  });

  it('writes «verified buyer» when the buyer prefers no name', async () => {
    const bought = await kit.buy(shop, { name: 'ريم الحربي' });
    await kit.deliver(shop, bought.orderId);
    await kit.send(await kit.linkPath(shop, bought.orderId), { line: bought.lineId, nameMode: 'verified' });
    expect((await reviewsOf(bought.orderId))[0]?.author).toBe('');
  });
});

describe('REV-2: the link', () => {
  it('answers the same for an unknown order, a forged signature, another store and an expired link', async () => {
    const bought = await kit.buy(shop);
    await kit.deliver(shop, bought.orderId);
    const path = await kit.linkPath(shop, bought.orderId);
    const other = await kit.pages.shop();
    const [, , sub, , signature] = path.split('/');
    const bad = [
      `/r/${sub}/${newId()}/${signature}`,
      `/r/${sub}/${bought.orderId}/${'A'.repeat(32)}`,
      `/r/${other.subdomain}/${bought.orderId}/${signature}`,
      `/r/nosuchshop/${bought.orderId}/${signature}`,
    ];
    const answers = [];
    for (const url of bad) {
      const reply = await kit.get(url);
      expect(reply.statusCode, url).toBe(404);
      answers.push(reply.body);
    }
    expect(new Set(answers).size).toBe(1);

    kit.pages.rig.clock.advance(61 * 24 * 60 * 60 * 1000);
    const late = await kit.get(path);
    expect(late.statusCode).toBe(404);
    expect(late.body).toBe(answers[0]);
    expect((await kit.send(path, { line: bought.lineId })).statusCode).toBe(404);
    expect(await reviewsOf(bought.orderId)).toEqual([]);
    kit.pages.rig.clock.advance(-61 * 24 * 60 * 60 * 1000);
  });

  it('stops after forty submissions of one link', async () => {
    const bought = await kit.buy(shop);
    await kit.deliver(shop, bought.orderId);
    const path = await kit.linkPath(shop, bought.orderId);
    for (let i = 0; i < 40; i += 1) expect((await kit.send(path, { line: bought.lineId, rating: '5' })).statusCode).toBe(200);
    expect((await kit.send(path, { line: bought.lineId, rating: '1' })).statusCode).toBe(404);
    expect((await reviewsOf(bought.orderId))[0]?.rating).toBe(5);
  });

  it('refuses a post from another site, and escapes what was written when it shows it again', async () => {
    const bought = await kit.buy(shop);
    await kit.deliver(shop, bought.orderId);
    const path = await kit.linkPath(shop, bought.orderId);
    expect((await kit.send(path, { line: bought.lineId }, { 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    const reply = await kit.send(path, { line: bought.lineId, title: '<script>x</script>', body: '"><img src=x>' });
    expect(reply.body).not.toContain('<script>x');
    expect(reply.body).not.toContain('"><img src=x>');
    expect(reply.body).toContain('&lt;script&gt;x');
  });
});
