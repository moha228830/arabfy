// ORD-16 on the checkout page: the refusal after five orders from one device tells the shopper how long to wait
// and offers the merchant's WhatsApp; the address is believed only when TRUST_PROXY names the proxy that says it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshIp, freshPhone } from '../orders/kit.ts';
import { CHECKOUT_HOST, formFor, keyOf, startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;

beforeAll(async () => {
  kit = await startPages();
});
afterAll(async () => {
  await kit.close();
});

async function readyShop(whatsapp: string): Promise<Shop> {
  const shop = await kit.shop({ stock: 40 });
  const admin = kit.rig.catalog.stores.td.admin;
  // Auto-confirm, so the five orders count against the device and not as five waiting ones.
  await admin.query('INSERT INTO order_settings (store_id, auto_confirm, whatsapp_number) VALUES ($1, true, $2) ON CONFLICT (store_id) DO UPDATE SET auto_confirm = true, whatsapp_number = $2', [shop.storeId, whatsapp]);
  return shop;
}

async function order(shop: Shop, ip: string, phone: string, headers: Record<string, string> = {}, language = 'ar'): ReturnType<Pages['post']> {
  const path = await kit.checkout(shop, await kit.cart(shop));
  const key = keyOf((await kit.get(CHECKOUT_HOST, path)).body);
  return kit.post(CHECKOUT_HOST, path, formFor(shop, key, { phone, name: 'سعد الأحمد' }), { ip, headers: { 'accept-language': language, ...headers } });
}

describe('the refusal page of the device cap', () => {
  it('offers the WhatsApp number of the store profile when the order settings have none (the number the footer shows)', async () => {
    const shop = await readyShop('');
    await kit.rig.catalog.stores.td.admin.query('UPDATE store_profile SET whatsapp = $2 WHERE store_id = $1', [shop.storeId, '+966501234567']);
    const ip = freshIp();
    const phone = freshPhone();
    for (let i = 0; i < 5; i += 1) expect((await order(shop, ip, phone)).statusCode).toBe(303);
    const refused = await order(shop, ip, phone);
    expect(refused.statusCode).toBe(429);
    expect(refused.body).toContain('href="https://wa.me/966501234567"');
  }, 60_000);


  it('says how long to wait, offers the merchant\'s WhatsApp, and keeps what was typed', async () => {
    const shop = await readyShop('+966501234567');
    const ip = freshIp();
    const phone = freshPhone();
    for (let i = 0; i < 5; i += 1) expect((await order(shop, ip, phone)).statusCode).toBe(303);
    kit.rig.clock.advance(20 * 60 * 1000);
    const refused = await order(shop, ip, phone);
    expect(refused.statusCode).toBe(429);
    expect(refused.body).toContain('40 دقيقة');
    expect(refused.body).toContain('href="https://wa.me/966501234567"');
    expect(refused.body).toContain('سعد الأحمد');
    const english = await order(shop, ip, phone, {}, 'en');
    expect(english.statusCode).toBe(429);
    expect(english.body).toContain('40 minutes');
    expect(english.body).toContain('WhatsApp');
  }, 60_000);

  it('shows no WhatsApp button when the merchant has no number', async () => {
    const shop = await readyShop('');
    const ip = freshIp();
    const phone = freshPhone();
    for (let i = 0; i < 5; i += 1) await order(shop, ip, phone);
    const refused = await order(shop, ip, phone);
    expect(refused.statusCode).toBe(429);
    expect(refused.body).not.toContain('wa.me');
  }, 60_000);
});
