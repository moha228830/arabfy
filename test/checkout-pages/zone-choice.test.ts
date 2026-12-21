// Audit item 2 (critical): a shopper who picks a delivery zone other than the default was refused (409) on the FIRST
// "place order" press, because the hidden `seen_total` carried the default zone's total. The page has no script, so the
// choices that move the total (zone, payment method) are links: following one shows the right
// total, and the form that places the order carries exactly the choice the total was computed for.
// The rule stays: a total that changed between display and order is refused (a forged or stale `seen_total`).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedZone } from '../checkout/kit.ts';
import { CHECKOUT_HOST, formFor, keyOf, seenTotalOf, startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;
let shop: Shop;

beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop();
  // The default zone (the first one) costs 10.00; this one 25.00.
  await seedZone(kit.rig, shop, { feeMinor: 2500n, nameEn: 'Tabuk' });
});
afterAll(async () => {
  await kit.close();
});

/** The zone the page opens on is the store's first one (the order is the store's, not the test's): the link of the OTHER zone, and the zone id it names. */
function otherZone(html: string): { readonly href: string; readonly zoneId: string } {
  const picks = /<section class="card picks"[\s\S]*?<\/section>/u.exec(html)?.[0];
  if (picks === undefined) throw new Error('the page has no choices that move the total as links');
  const link = /<a href="([^"]*zone_id=([0-9a-f-]{36})[^"]*)"/u.exec(picks);
  if (link?.[1] === undefined || link[2] === undefined) throw new Error('the page offers no other zone as a link');
  return { href: link[1].replaceAll('&amp;', '&'), zoneId: link[2] };
}

/** What a browser posts from the page's `<form method="post">`: its hidden fields, plus what the shopper types. */
function submitPostForm(html: string, typed: Readonly<Record<string, string>>): Record<string, string> {
  const form = /<form method="post"[^>]*>([\s\S]*?)<\/form>/u.exec(html);
  if (form?.[1] === undefined) throw new Error('the page has no form that places the order');
  const fields: Record<string, string> = {};
  for (const input of form[1].matchAll(/<input[^>]*type="hidden"[^>]*>/gu)) {
    const name = /name="([^"]+)"/u.exec(input[0])?.[1];
    if (name !== undefined) fields[name] = /value="([^"]*)"/u.exec(input[0])?.[1] ?? '';
  }
  return { ...fields, ...typed };
}

const DETAILS = { name: 'سعد', phone: '+966501234567', city: 'جدة', line1: 'شارع التحلية 12' };

describe('choosing a delivery zone other than the default', () => {
  it('shows that zone\'s total before submit, and the first press of "place order" is accepted', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop));
    const first = await kit.get(CHECKOUT_HOST, path);
    const defaultTotal = seenTotalOf(first.body);
    expect(['5500', '7000']).toContain(defaultTotal);
    const other = otherZone(first.body);
    const otherTotal = defaultTotal === '5500' ? '7000' : '5500';

    const chosen = await kit.get(CHECKOUT_HOST, other.href);
    expect(chosen.statusCode).toBe(200);
    // 45.00 plus that zone's delivery: the page shows it before anything is posted.
    expect(chosen.body).toContain(otherTotal === '7000' ? '70.00' : '55.00');
    expect(seenTotalOf(chosen.body)).toBe(otherTotal);

    const before = await kit.orderCount(shop);
    const placed = await kit.post(CHECKOUT_HOST, path, submitPostForm(chosen.body, DETAILS));
    expect(placed.statusCode).toBe(303);
    expect(await kit.orderCount(shop)).toBe(before + 1);
    const row = await kit.rig.catalog.stores.td.admin.query<{ total_minor: string; delivery_zone_id: string }>('SELECT total_minor::text, zone_id AS delivery_zone_id FROM orders WHERE store_id = $1 ORDER BY number DESC LIMIT 1', [shop.storeId]);
    expect(row.rows[0]).toEqual({ total_minor: otherTotal, delivery_zone_id: other.zoneId });
  });

  it('still refuses a total that changed between display and order: the default zone\'s total sent with the other zone', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop));
    const page = await kit.get(CHECKOUT_HOST, path);
    const key = keyOf(page.body);
    const other = otherZone(page.body);
    const before = await kit.orderCount(shop);
    const stale = await kit.post(CHECKOUT_HOST, path, { ...formFor(shop, key, { zone_id: other.zoneId }), seen_total: seenTotalOf(page.body) });
    expect(stale.statusCode).toBe(409);
    expect(await kit.orderCount(shop)).toBe(before);
  });
});
