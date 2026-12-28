// CNS-1 (spec 18.15): the consent box of the checkout page is not ticked; ticked it says yes, from checkout, with the time;
// unticked changes nothing; a shopper who unsubscribed and ticks again says yes.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshPhone, normalised } from '../orders/kit.ts';
import { CHECKOUT_HOST, formFor, keyOf, startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;
let shop: Shop;

beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

async function page(language = 'ar'): Promise<{ readonly path: string; readonly html: string }> {
  const path = await kit.checkout(shop, await kit.cart(shop));
  return { path, html: (await kit.get(CHECKOUT_HOST, path, { 'accept-language': language })).body };
}

async function place(phone: string, extra: Readonly<Record<string, string>>): Promise<void> {
  const { path, html } = await page();
  expect((await kit.post(CHECKOUT_HOST, path, formFor(shop, keyOf(html), { phone, ...extra }))).statusCode).toBe(303);
  // Confirmed at once: the cap on orders waiting per phone is not what is tested here.
  const waiting = await kit.rig.catalog.stores.td.admin.query<{ id: string }>("SELECT id FROM orders WHERE store_id = $1 AND status = 'pending_confirmation'", [shop.storeId]);
  for (const order of waiting.rows) await kit.orders.perform(shop.owner, order.id, { action: 'confirm' });
}

const consent = async (phone: string): Promise<{ marketing_consent: string; marketing_consent_source: string | null; at: string | null }> => {
  const r = await kit.rig.catalog.stores.td.admin.query<{ marketing_consent: string; marketing_consent_source: string | null; at: string | null }>(
    'SELECT marketing_consent, marketing_consent_source, marketing_consent_at::text AS at FROM customers WHERE store_id = $1 AND phone = $2',
    [shop.storeId, normalised(phone)],
  );
  return r.rows[0] ?? { marketing_consent: 'missing', marketing_consent_source: null, at: null };
};

describe('CNS-1: the consent box', () => {
  it('is there, unticked, in the language of the page', async () => {
    const { html } = await page('ar');
    const box = /<input[^>]*name="marketing_consent"[^>]*>/u.exec(html)?.[0] ?? '';
    expect(box).toContain('type="checkbox"');
    expect(box).not.toContain('checked');
    expect(html).toContain('أوافق على استلام العروض');
    expect((await page('en')).html).toContain('I agree to receive offers');
  });

  it('keeps the tick when the page is drawn again for a new total', async () => {
    const { path, html } = await page();
    const again = await kit.post(CHECKOUT_HOST, path, formFor(shop, keyOf(html), { marketing_consent: 'yes', intent: 'preview' }));
    expect(/<input[^>]*name="marketing_consent"[^>]*>/u.exec(again.body)?.[0]).toContain('checked');
  });

  it('says yes, from checkout, with the time, when ticked', async () => {
    const phone = freshPhone();
    await place(phone, { marketing_consent: 'yes' });
    expect(await consent(phone)).toMatchObject({ marketing_consent: 'yes', marketing_consent_source: 'checkout' });
    expect((await consent(phone)).at).not.toBeNull();
  });

  it('changes nothing when unticked, on a new customer and on one who already said yes or no', async () => {
    const fresh = freshPhone();
    await place(fresh, {});
    expect(await consent(fresh)).toEqual({ marketing_consent: 'unknown', marketing_consent_source: null, at: null });
    const known = freshPhone();
    await place(known, { marketing_consent: 'yes' });
    const before = await consent(known);
    await place(known, {});
    expect(await consent(known)).toEqual(before);
    await kit.rig.catalog.stores.td.admin.query("UPDATE customers SET marketing_consent = 'no', marketing_consent_source = 'unsubscribe' WHERE store_id = $1 AND phone = $2", [shop.storeId, normalised(known)]);
    await place(known, {});
    expect(await consent(known)).toMatchObject({ marketing_consent: 'no', marketing_consent_source: 'unsubscribe' });
    // Ticking again is a yes again.
    await place(known, { marketing_consent: 'yes' });
    expect(await consent(known)).toMatchObject({ marketing_consent: 'yes', marketing_consent_source: 'checkout' });
  });
});
