// Audit item 2 (critical): a shopper who picks a delivery zone other than the default was refused (409) on the FIRST
// "place order" press, because the hidden `seen_total` carried the default zone's total. The page has no script, so the
// choices that move the total (zone, payment method) are buttons of the form: pressing one shows the right
// total, and the form that places the order carries exactly the choice the total was computed for.
// Audit round 4 (item 5): those choices were GET links, so following one reloaded the page and lost what the shopper had typed.
// They are buttons of the order form itself now: pressing one posts the form, the server quotes the new total and draws the
// page again with every typed value in it, and nothing is placed, held or kept anywhere new.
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

/** The zone the page opens on is the store's first one (the order is the store's, not the test's): the button of the OTHER zone, and the zone id it names. */
function otherZone(html: string): { readonly zoneId: string } {
  const form = /<form method="post"[^>]*>[\s\S]*?<\/form>/u.exec(html)?.[0];
  if (form === undefined) throw new Error('the page has no order form');
  const button = /<button type="submit" name="pick_zone" value="([0-9a-f-]{36})"/u.exec(form);
  if (button?.[1] === undefined) throw new Error('the form offers no other zone as a button');
  return { zoneId: button[1] };
}

/** What a browser posts from the page's `<form method="post">`: its hidden fields, what the shopper typed, and the button pressed. */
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
const ALL_TYPED = { ...DETAILS, email: 'saad@example.com', line2: 'الدور الثاني', notes: 'اتصل قبل الوصول', coupon: 'NOPE10' };

/** The value a form field of the page carries (input value or textarea text), unescaped enough to compare. */
function valueOf(html: string, name: string): string {
  const input = new RegExp(`<input[^>]*name="${name}"[^>]*value="([^"]*)"`, 'u').exec(html);
  if (input?.[1] !== undefined) return input[1];
  return new RegExp(`<textarea[^>]*name="${name}"[^>]*>([^<]*)</textarea>`, 'u').exec(html)?.[1] ?? '';
}

describe('choosing a delivery zone other than the default', () => {
  it('shows that zone\'s total after the press, and the first press of "place order" is accepted', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop));
    const first = await kit.get(CHECKOUT_HOST, path);
    const defaultTotal = seenTotalOf(first.body);
    expect(['5500', '7000']).toContain(defaultTotal);
    const other = otherZone(first.body);
    const otherTotal = defaultTotal === '5500' ? '7000' : '5500';

    const chosen = await kit.post(CHECKOUT_HOST, path, submitPostForm(first.body, { ...DETAILS, pick_zone: other.zoneId }));
    expect(chosen.statusCode).toBe(200);
    // 45.00 plus that zone's delivery: the page shows it before anything is placed.
    expect(chosen.body).toContain(otherTotal === '7000' ? '70.00' : '55.00');
    expect(seenTotalOf(chosen.body)).toBe(otherTotal);

    const before = await kit.orderCount(shop);
    const placed = await kit.post(CHECKOUT_HOST, path, submitPostForm(chosen.body, DETAILS));
    expect(placed.statusCode).toBe(303);
    expect(await kit.orderCount(shop)).toBe(before + 1);
    const row = await kit.rig.catalog.stores.td.admin.query<{ total_minor: string; delivery_zone_id: string }>('SELECT total_minor::text, zone_id AS delivery_zone_id FROM orders WHERE store_id = $1 ORDER BY number DESC LIMIT 1', [shop.storeId]);
    expect(row.rows[0]).toEqual({ total_minor: otherTotal, delivery_zone_id: other.zoneId });
  });

  it('keeps everything the shopper typed when they press a zone, places nothing, and keeps the same idempotency key', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop));
    const first = await kit.get(CHECKOUT_HOST, path);
    const before = await kit.orderCount(shop);
    const chosen = await kit.post(CHECKOUT_HOST, path, submitPostForm(first.body, { ...ALL_TYPED, pick_zone: otherZone(first.body).zoneId }));
    expect(chosen.statusCode).toBe(200);
    for (const [name, value] of Object.entries(ALL_TYPED)) expect(valueOf(chosen.body, name), name).toBe(value);
    expect(keyOf(chosen.body)).toBe(keyOf(first.body));
    expect(await kit.orderCount(shop)).toBe(before);
    // The zone is marked chosen and is no longer a button.
    expect(chosen.body).not.toContain(`name="pick_zone" value="${otherZone(first.body).zoneId}"`);
  });

  it('keeps everything typed when they press a payment method, and the method is the one pressed', async () => {
    const withManual = await kit.shop({ manual: 'حوّل إلى الآيبان 123' });
    const path = await kit.checkout(withManual, await kit.cart(withManual));
    const first = await kit.get(CHECKOUT_HOST, path);
    expect(first.body).toContain('name="pick_method" value="manual"');
    const chosen = await kit.post(CHECKOUT_HOST, path, submitPostForm(first.body, { ...ALL_TYPED, pick_method: 'manual' }));
    expect(chosen.statusCode).toBe(200);
    for (const [name, value] of Object.entries(ALL_TYPED)) expect(valueOf(chosen.body, name), name).toBe(value);
    expect(valueOf(chosen.body, 'payment_method')).toBe('manual');
    expect(chosen.body).toContain('name="pick_method" value="cod"');
    expect(chosen.body).not.toContain('name="pick_method" value="manual"');
  });

  it('draws no choice as a link any more, and puts a default button first so Enter in a field only updates the total', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop));
    const page = (await kit.get(CHECKOUT_HOST, path)).body;
    expect(page).not.toMatch(/<a href="[^"]*zone_id=/u);
    const firstButton = /<form method="post"[^>]*>[\s\S]*?(<button[^>]*>)/u.exec(page)?.[1] ?? '';
    expect(firstButton).toContain('name="intent" value="update"');
  });

  it('refuses a press posted from another site, like any post of the form', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop));
    const first = await kit.get(CHECKOUT_HOST, path);
    const forged = await kit.post(CHECKOUT_HOST, path, submitPostForm(first.body, { pick_zone: otherZone(first.body).zoneId }), { headers: { origin: 'https://evil.example' } });
    expect(forged.statusCode).toBe(403);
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
