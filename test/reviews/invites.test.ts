// REV-8 (spec 18.15): after delivery one invitation goes to the buyer's address, once, and its link opens the review page.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECKOUT_ORIGIN, startReviews, type ReviewsKit, type Shop } from './kit.ts';
import { jobsOf } from '../../src/compose/feature.ts';

let kit: ReviewsKit;
let shop: Shop;

beforeAll(async () => {
  kit = await startReviews();
  shop = await kit.pages.shop();
});
afterAll(async () => {
  await kit.close();
});

const run = async (): Promise<void> => {
  for (const job of jobsOf(kit.m27b.features)) await job.run();
};

describe('REV-8: the invitation', () => {
  it('goes once, after delivery only, to a buyer with an address', async () => {
    const delivered = await kit.buy(shop, { email: 'buyer@example.com' });
    const waiting = await kit.buy(shop, { email: 'other@example.com' });
    const nameless = await kit.buy(shop);
    await kit.deliver(shop, delivered.orderId);
    await kit.deliver(shop, nameless.orderId);
    await run();
    await run();
    expect(kit.mails.map((m) => m.to)).toEqual(['buyer@example.com']);
    const link = /(http:\/\/\S+\/r\/\S+)/u.exec(kit.mails[0]?.text ?? '')?.[1] ?? '';
    expect(link.startsWith(CHECKOUT_ORIGIN)).toBe(true);
    expect((await kit.get(link.slice(CHECKOUT_ORIGIN.length))).statusCode).toBe(200);
    expect(await kit.query('SELECT 1 FROM review_links WHERE order_id = $1', [waiting.orderId])).toEqual([]);
  });

  it('sends none when the store turned invitations off', async () => {
    const quiet = await kit.pages.shop();
    await kit.m27b.reviews.saveSettings(quiet.owner, { publishMode: 'hold', invites: false, blockedWords: [] });
    const bought = await kit.buy(quiet, { email: 'quiet@example.com' });
    await kit.deliver(quiet, bought.orderId);
    const before = kit.mails.length;
    await run();
    expect(kit.mails.length).toBe(before);
  });
});
