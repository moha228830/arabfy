// CAT-14: a cart line is the variant, the add-ons chosen and the shopper's note. The same variant with other add-ons is
// another line; the same choice made twice is one line; a choice is checked against the product's groups on the server.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import type { CartRequest, CartResult } from '../../src/modules/checkout/index.ts';
import { burger, type Burger } from './addons-support.ts';
import { createHttpKit, type HttpKit, type Merchant } from './http-kit.ts';

let kit: HttpKit;
let shop: Merchant;
let item: Burger;

beforeAll(async () => {
  kit = await createHttpKit();
  shop = await kit.newMerchant();
  item = await burger(kit, shop, 4000n);
});

afterAll(async () => {
  await kit.close();
});

const shopper = (token: string | undefined): CartRequest => ({ subdomain: shop.subdomain, token });

async function refusedWith(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return 'accepted';
}

function tokenOf(result: CartResult): string {
  if (result.token === undefined) throw new Error('no cart token');
  return result.token;
}

const add = (token: string | undefined, over: { addons?: readonly string[]; note?: string; quantity?: number }) =>
  kit.checkout.addToCart({ ...shopper(token), variantId: item.variantId, quantity: over.quantity ?? 1, addonOptionIds: over.addons ?? [item.option.Medium ?? ''], ...(over.note === undefined ? {} : { note: over.note }) });

describe('a line is the variant, its add-ons and its note', () => {
  it('keeps the same variant with different add-ons as two lines, priced on the server', async () => {
    const first = await add(undefined, { addons: [item.option.Medium ?? ''] });
    const token = tokenOf(first);
    const second = await add(token, { addons: [item.option.Large ?? '', item.option.Cheese ?? ''] });
    expect(second.cart.lines).toHaveLength(2);
    expect(second.cart.lines.map((l) => l.unitPriceMinor)).toEqual(['4000', '4800']);
    expect(second.cart.subtotalMinor).toBe('8800');
    expect(second.cart.lines[1]?.addons.map((a) => a.nameEn)).toEqual(['Large', 'Cheese']);
    expect(second.cart.lines[1]?.addons.map((a) => a.deltaMinor)).toEqual(['500', '300']);
    expect(second.cart.lines[0]?.key).not.toBe(second.cart.lines[1]?.key);
  });

  it('makes one line of the same choice added twice, whatever order the add-ons came in', async () => {
    const a = await add(undefined, { addons: [item.option.Medium ?? '', item.option.Egg ?? '', item.option.Cheese ?? ''] });
    const b = await add(tokenOf(a), { addons: [item.option.Cheese ?? '', item.option.Medium ?? '', item.option.Egg ?? ''], quantity: 2 });
    expect(b.cart.lines).toHaveLength(1);
    expect(b.cart.lines[0]?.quantity).toBe(3);
  });

  it('makes another line of a different note, and keeps the note', async () => {
    const a = await add(undefined, { note: 'no onions' });
    const b = await add(tokenOf(a), { note: 'extra napkins' });
    const c = await add(tokenOf(a), { note: 'no onions' });
    expect(b.cart.lines).toHaveLength(2);
    expect(c.cart.lines).toHaveLength(2);
    expect(c.cart.lines.map((l) => [l.note, l.quantity])).toEqual([['no onions', 2], ['extra napkins', 1]]);
  });

  it('changes and removes the line named by its key, leaving the other line of the same variant alone', async () => {
    const a = await add(undefined, { addons: [item.option.Medium ?? ''] });
    const token = tokenOf(a);
    const b = await add(token, { addons: [item.option.Large ?? ''] });
    const [plain, large] = b.cart.lines;
    const changed = await kit.checkout.changeCart({ ...shopper(token), variantId: large?.key, quantity: 3 });
    expect(changed.cart.lines.map((l) => l.quantity)).toEqual([1, 3]);
    const removed = await kit.checkout.changeCart({ ...shopper(token), variantId: plain?.key, quantity: 0 });
    expect(removed.cart.lines.map((l) => l.key)).toEqual([large?.key]);
  });

  it('keeps each line apart in a bulk update, by position', async () => {
    const a = await add(undefined, { addons: [item.option.Medium ?? ''] });
    const token = tokenOf(a);
    await add(token, { addons: [item.option.Large ?? ''] });
    const updated = await kit.checkout.updateCart({ ...shopper(token), updates: [2, 4] });
    expect(updated.cart.lines.map((l) => l.quantity)).toEqual([2, 4]);
  });
});

describe('the choice is checked on the server', () => {
  it('refuses a cart without the add-ons a group requires', async () => {
    expect(await refusedWith(add(undefined, { addons: [] }))).toBe('checkout.addon_required');
    expect(await refusedWith(add(undefined, { addons: [item.option.Cheese ?? ''] }))).toBe('checkout.addon_required');
  });

  it('refuses more choices than a group allows', async () => {
    expect(await refusedWith(add(undefined, { addons: [item.option.Medium ?? '', item.option.Large ?? ''] }))).toBe('checkout.addon_too_many');
    expect(await refusedWith(add(undefined, { addons: [item.option.Medium ?? '', item.option.Cheese ?? '', item.option.Egg ?? '', item.option.Pickles ?? ''] }))).toBe('checkout.addon_too_many');
  });

  it('refuses an option that is not this product\'s, or not an option at all', async () => {
    const other = await burger(kit, shop, 1000n);
    expect(await refusedWith(add(undefined, { addons: [item.option.Medium ?? '', other.option.Cheese ?? ''] }))).toBe('checkout.addon_unknown');
    expect(await refusedWith(add(undefined, { addons: [item.option.Medium ?? '', 'not-an-id'] }))).toBe('checkout.addon_unknown');
    expect(await refusedWith(add(undefined, { addons: [item.option.Medium ?? '', '00000000-0000-4000-8000-000000000000'] }))).toBe('checkout.addon_unknown');
  });

  it('refuses a note over 200 characters, and makes no cart of a refused first add', async () => {
    const before = await kit.h.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM carts WHERE store_id = $1', [shop.storeId]);
    expect(await refusedWith(add(undefined, { note: 'x'.repeat(201) }))).toBe('checkout.note_too_long');
    expect(await refusedWith(add(undefined, { addons: [] }))).toBe('checkout.addon_required');
    const after = await kit.h.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM carts WHERE store_id = $1', [shop.storeId]);
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });

  it('drops a line, and says so, when the merchant changed the product\'s add-ons since', async () => {
    const own = await burger(kit, shop, 2000n);
    const added = await kit.checkout.addToCart({ ...shopper(undefined), variantId: own.variantId, quantity: 1, addonOptionIds: [own.option.Medium ?? ''] });
    // The merchant makes the size group take two choices at least: what the shopper chose is no longer a valid choice.
    await kit.catalog.setAddons(shop.actor, own.productId, [{ id: own.group.Size, nameAr: 'الحجم', nameEn: 'Size', minChoices: 2, maxChoices: 2, options: [
      { id: own.option.Medium, nameAr: 'وسط', nameEn: 'Medium', priceDeltaMinor: '0' },
      { id: own.option.Large, nameAr: 'كبير', nameEn: 'Large', priceDeltaMinor: '500' },
    ] }]);
    const read = await kit.checkout.readCart(shopper(tokenOf(added)));
    expect(read.cart.lines).toHaveLength(0);
    expect(read.cart.notices.map((n) => n.code)).toEqual(['checkout.cart_addons_changed']);
  });
});

describe('over HTTP', () => {
  it('takes add-on ids and a note from the form, and ignores a price the browser adds', async () => {
    const added = await kit.post(shop.host, '/cart/add', { id: item.variantId, quantity: 1, 'addons[]': [item.option.Large ?? '', item.option.Egg ?? ''], note: 'cut in half', price: '1', unitPriceMinor: '1' }, { json: false, headers: { accept: 'application/json' } });
    expect(added.status).toBe(200);
    const cart = (added.body as { cart: { lines: { unitPriceMinor: string; note: string; addons: { nameEn: string }[] }[] } }).cart;
    expect(cart.lines[0]).toMatchObject({ unitPriceMinor: '4750', note: 'cut in half' });
    expect(cart.lines[0]?.addons.map((a) => a.nameEn)).toEqual(['Large', 'Egg']);
  });

  it('answers a missing required add-on with 400 and its code', async () => {
    const refused = await kit.post(shop.host, '/cart/add', { id: item.variantId, quantity: 1 }, { headers: { accept: 'application/json' } });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'checkout.addon_required' });
  });
});
