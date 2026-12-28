// CMP-5 (spec 18.15): an order counts for a campaign when the shopper's visit carried the campaign's UTM within five
// days before it; the campaign page shows those orders, their revenue and the visits.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCampaigns, type CampaignsKit, type Shop } from './kit.ts';

const DAY = 24 * 60 * 60 * 1000;

let kit: CampaignsKit;
let shop: Shop;

beforeAll(async () => {
  kit = await startCampaigns();
  shop = await kit.pages.shop();
});
afterAll(async () => {
  await kit.close();
});

/** A visit that carried `utm`, bound to the cart the shopper then checks out, `daysAgo` before the order. */
async function buyAfterVisit(utm: { source: string; medium: string; campaign: string }, daysAgo: number): Promise<string> {
  const token = await kit.pages.cart(shop);
  const [cart] = await kit.query<{ id: string }>('SELECT id FROM carts WHERE store_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [shop.storeId]);
  await kit.query(
    `INSERT INTO traffic_carts (store_id, cart_id, session_id, source, utm_source, utm_medium, utm_campaign, device, bound_at)
     VALUES ($1, $2, $3, 'email', $4, $5, $6, 'mobile', $7)`,
    [shop.storeId, cart?.id, randomUUID(), utm.source, utm.medium, utm.campaign, new Date(kit.pages.rig.clock.now().getTime() - daysAgo * DAY)],
  );
  return (await kit.place(shop, token)).orderId;
}

const results = async (id: string): Promise<{ orders: number; revenueMinor: string; clicks: number }> => (await kit.m27b.campaigns.get(shop.owner, id)).results;

describe('CMP-5: what a campaign brought', () => {
  it('counts an order within five days of the visit, and no other', async () => {
    const campaign = await kit.create(shop);
    const other = await kit.create(shop);
    const counted = await buyAfterVisit({ source: 'arabfy', medium: 'email', campaign }, 4);
    await buyAfterVisit({ source: 'arabfy', medium: 'email', campaign }, 6);
    await buyAfterVisit({ source: 'news', medium: 'email', campaign }, 1);
    await buyAfterVisit({ source: 'arabfy', medium: 'email', campaign: other }, 1);
    await kit.buy(shop);

    const [order] = await kit.query<{ total: string }>('SELECT total_minor::text AS total FROM orders WHERE id = $1', [counted]);
    expect(await results(campaign)).toMatchObject({ orders: 1, revenueMinor: order?.total });
    expect(await results(other)).toMatchObject({ orders: 1 });
  });

  it('counts the visits that carried its link', async () => {
    const campaign = await kit.create(shop);
    await kit.query("INSERT INTO traffic_hourly (store_id, hour, dim, key, sessions, visitors, viewed, carted, checkout, ordered, orders) VALUES ($1, date_trunc('hour', now()), 'campaign', $2, 7, 0, 0, 0, 0, 0, 0)", [shop.storeId, `${campaign}\tarabfy\temail`]);
    expect((await results(campaign)).clicks).toBe(7);
  });
});
