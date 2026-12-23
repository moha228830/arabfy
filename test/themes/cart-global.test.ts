// The theme's `cart` is the shopper's real cart (spec 10.1, 11.3), read through HTTP with
// the real storefront and the real checkout: a line added is on /cart with its price and the
// total, a line whose product left the shop is gone with the shopper told why, and a cart
// is only ever that shopper's, on that shop's host.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { badgeOf, seedShopWithProduct, Shopper, startCartHarness, type ShopWithProduct } from './cart-kit.ts';
import { seedProduct } from './db-seed.ts';
import type { Harness } from './storefront-kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await startCartHarness();
});

afterAll(async () => {
  await h.close();
});

const text = (html: string): string => html.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ');

describe('the cart global', () => {
  it('shows a line added to the cart, with its name, price, quantity and the total', async () => {
    const shop = await seedShopWithProduct(h, 'cg-lines');
    const shopper = new Shopper(h, shop.subdomain);
    await shopper.add(shop.variantId, 3);
    const page = await shopper.get('/cart');
    expect(page.statusCode).toBe(200);
    expect(badgeOf(page)).toBe(3);
    expect(page.body).toContain('href="/products/oud"');
    expect(text(page.body)).toContain('عود');
    expect(page.body).toMatch(/name="updates\[\]" value="3"/u);
    // 25.00 each, 75.00 for the line and for the total.
    expect(text(page.body)).toContain('25.00');
    // Counted in the page's main part: the sliding cart in the layout carries the same lines.
    const main = /<main[\s\S]*<\/main>/u.exec(page.body)?.[0] ?? '';
    expect(text(main).match(/75\.00/gu)).toHaveLength(2);
    expect(page.body).not.toContain('disabled>');
  });

  it('exposes the lines to Liquid in minor units with the fields a theme reads', async () => {
    const shop = await seedShopWithProduct(h, 'cg-fields');
    const shopper = new Shopper(h, shop.subdomain);
    await shopper.add(shop.variantId, 2);
    await shopper.get('/cart');
    const request = h.calls.renderRequests.at(-1);
    expect(request?.cart).toMatchObject({ itemCount: 2, totalPrice: 5000, currency: 'QAR', items: [{ variantId: shop.variantId, productHandle: 'oud', title: 'عود', price: 2500, linePrice: 5000, quantity: 2 }], notices: [] });
  });

  it('takes an archived product out of the cart and says so, once', async () => {
    const shop = await seedShopWithProduct(h, 'cg-archived');
    const kept = await seedProduct(h.td, shop.storeId, { handle: 'musk', titleAr: 'مسك', titleEn: 'Musk', variants: [{ price: 1000, available: 5 }] });
    const shopper = new Shopper(h, shop.subdomain);
    await shopper.add(shop.variantId, 1);
    await shopper.add(kept.variantIds[0] ?? '', 1);
    await h.td.admin.query(`UPDATE catalog_products SET status = 'archived' WHERE store_id = $1 AND id = $2`, [shop.storeId, shop.productId]);

    const page = await shopper.get('/cart');
    expect(badgeOf(page)).toBe(1);
    expect(page.body).not.toContain('href="/products/oud"');
    expect(page.body).toContain('href="/products/musk"');
    expect(text(page.body)).toContain('لم يعد «عود» متاحًا');

    const again = await shopper.get('/cart');
    expect(text(again.body)).not.toContain('لم يعد');
    expect(badgeOf(again)).toBe(1);
  });

  it('brings 50 down to what an order may hold and says so on the cart page, once (audit round 5)', async () => {
    const shop = await seedShopWithProduct(h, 'cg-capped');
    await h.td.admin.query('UPDATE catalog_variants SET available = 100 WHERE store_id = $1 AND id = $2', [shop.storeId, shop.variantId]);
    const shopper = new Shopper(h, shop.subdomain);
    await shopper.add(shop.variantId, 50);
    const page = await shopper.get('/cart');
    expect(page.body).toMatch(/name="updates\[\]" value="10"/u);
    expect(badgeOf(page)).toBe(10);
    expect(text(page.body)).toContain('أقصى كمية يمكن طلبها من «عود» هي 10');
    expect(page.body).toContain('class="notice"');
    expect(text((await shopper.get('/cart')).body)).not.toContain('أقصى كمية');
  });

  it('tells a shopper whose line sold out, in the shop\'s language', async () => {
    const shop = await seedShopWithProduct(h, 'cg-soldout');
    const shopper = new Shopper(h, shop.subdomain);
    await shopper.add(shop.variantId, 1);
    await h.td.admin.query(`UPDATE catalog_variants SET available = 0 WHERE store_id = $1 AND id = $2`, [shop.storeId, shop.variantId]);
    const page = await shopper.get('/cart');
    expect(badgeOf(page)).toBe(0);
    expect(text(page.body)).toContain('نفد «عود» من المخزون');
    expect(page.body).toContain('class="notice"');
  });

  it('says the same in English when the shop\'s language is English', async () => {
    const shop = await seedShopWithProduct(h, 'cg-english');
    await h.td.admin.query(`UPDATE store_profile SET primary_locale = 'en' WHERE store_id = $1`, [shop.storeId]);
    const shopper = new Shopper(h, shop.subdomain);
    await shopper.add(shop.variantId, 1);
    await h.td.admin.query(`UPDATE catalog_products SET status = 'archived' WHERE store_id = $1 AND id = $2`, [shop.storeId, shop.productId]);
    const page = await shopper.get('/cart');
    expect(text(page.body)).toContain('“Oud” is no longer available and was removed from your cart.');
  });

  it('gives a cookie from another store an empty cart', async () => {
    const mine = await seedShopWithProduct(h, 'cg-mine');
    const theirs = await seedShopWithProduct(h, 'cg-theirs');
    const shopper = new Shopper(h, mine.subdomain);
    await shopper.add(mine.variantId, 2);
    expect(badgeOf(await shopper.get('/cart'))).toBe(2);
    const sameCookieElsewhere = new Shopper(h, theirs.subdomain, shopper.cookieHeader);
    const page = await sameCookieElsewhere.get('/cart');
    expect(badgeOf(page)).toBe(0);
    expect(text(page.body)).toContain('سلتك فارغة');
  });
});

async function shopWithWhatsapp(subdomain: string, whatsapp: string | null): Promise<ShopWithProduct> {
  const shop = await seedShopWithProduct(h, subdomain);
  await h.td.admin.query('UPDATE store_profile SET whatsapp = $2 WHERE store_id = $1', [shop.storeId, whatsapp]);
  return shop;
}

describe('the WhatsApp order button (spec 10.5)', () => {
  it('is a plain link to wa.me with the product in the text, on the product page', async () => {
    const shop = await shopWithWhatsapp('wa-product', '+974 5000-0000');
    const page = await new Shopper(h, shop.subdomain).get('/products/oud');
    const link = /<a [^>]*href="(https:\/\/wa\.me\/[^"]*)"/u.exec(page.body)?.[1];
    expect(link).toBeDefined();
    const url = new URL(link ?? '');
    expect(url.host).toBe('wa.me');
    expect(url.pathname).toBe('/97450000000');
    expect(url.searchParams.get('text')).toContain('عود');
    expect(link).not.toContain(' ');
  });

  it('carries the cart\'s lines and total on the cart page', async () => {
    const shop = await shopWithWhatsapp('wa-cart', '97450000000');
    const shopper = new Shopper(h, shop.subdomain);
    await shopper.add(shop.variantId, 2);
    const page = await shopper.get('/cart');
    const link = /<a [^>]*href="(https:\/\/wa\.me\/[^"]*)"/u.exec(page.body)?.[1];
    const message = new URL(link ?? 'https://wa.me/').searchParams.get('text') ?? '';
    expect(message).toContain('عود');
    expect(message).toContain('50.00');
  });

  it('is not there when the shop has no WhatsApp number', async () => {
    const shop = await shopWithWhatsapp('wa-none', null);
    const shopper = new Shopper(h, shop.subdomain);
    await shopper.add(shop.variantId, 1);
    expect((await shopper.get('/products/oud')).body).not.toContain('wa.me');
    expect((await shopper.get('/cart')).body).not.toContain('wa.me');
  });
});
