// ABN-1: the cart door that keeps a shopper's phone or e-mail: the phone is made the same as an order's, a wrong value is
// refused with a code, a cart that does not exist cannot take one, and another site cannot post to it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessionHash, startPages, type Pages, type Shop } from '../checkout-pages/kit.ts';

let kit: Pages;
let shop: Shop;
beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

const contactOf = async (cartToken: string): Promise<{ phone: string | null; email: string | null; has_contact: boolean }> => {
  const hash = sessionHash(cartToken);
  const r = await kit.rig.catalog.stores.td.admin.query<{ phone: string | null; email: string | null; has_contact: boolean }>('SELECT phone, email, has_contact FROM carts WHERE token_hash = $1', [hash]);
  return r.rows[0] ?? { phone: null, email: null, has_contact: false };
};
const send = (cart: string | undefined, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  kit.post(shop.host, '/cart/contact', fields, { headers: { ...(cart === undefined ? {} : { cookie: `__Host-cart=${cart}` }), accept: 'application/json', ...headers } });

describe('ABN-1: /cart/contact', () => {
  it('keeps a phone made the same as an order\'s phone, and an e-mail in lower case', async () => {
    const cart = await kit.cart(shop);
    expect((await send(cart, { phone: '0555 123 456' })).statusCode).toBe(200);
    expect(await contactOf(cart)).toEqual({ phone: '+966555123456', email: null, has_contact: true });
    expect((await send(cart, { email: 'Sara@Example.TEST' })).statusCode).toBe(200);
    expect(await contactOf(cart)).toEqual({ phone: '+966555123456', email: 'sara@example.test', has_contact: true });
    // The same shopper in another form of the same number: one phone.
    expect((await send(cart, { phone: '+966 555 123 456' })).statusCode).toBe(200);
    expect((await contactOf(cart)).phone).toBe('+966555123456');
  });

  it('refuses nothing given, a bad e-mail and a bad phone, each with its code', async () => {
    const cart = await kit.cart(shop);
    const cases: readonly [Record<string, string>, string][] = [
      [{}, 'checkout.contact_required'],
      [{ email: 'not-an-email' }, 'checkout.contact_email_invalid'],
      [{ phone: '123' }, 'checkout.contact_phone_invalid'],
    ];
    for (const [fields, code] of cases) {
      const reply = await send(cart, fields);
      expect(reply.statusCode).toBe(400);
      expect(reply.json()).toMatchObject({ code });
    }
    expect((await contactOf(cart)).has_contact).toBe(false);
  });

  it('needs a cart: with none there is nothing to keep it on', async () => {
    const reply = await send(undefined, { phone: '0555123456' });
    expect(reply.statusCode).toBe(409);
    expect(reply.json()).toMatchObject({ code: 'checkout.contact_no_cart' });
  });

  it('is not accepted from another site, and answers in the shopper\'s language', async () => {
    const cart = await kit.cart(shop);
    const foreign = await send(cart, { phone: '0555123456' }, { origin: 'http://evil.example' });
    expect(foreign.statusCode).toBe(403);
    expect((await contactOf(cart)).has_contact).toBe(false);
    const english = await send(cart, { email: 'x' }, { 'accept-language': 'en' });
    expect(english.json()).toMatchObject({ message: 'The e-mail is not valid' });
  });
});
