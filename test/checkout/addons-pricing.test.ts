// CAT-15: add-ons are priced on the server, never by the browser (ORD-1). The hold prices the variant plus the options chosen,
// refuses a choice the product's groups do not allow, and a later change of an option's price moves the next quote, not an order made.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { burgerVia, type Burger } from './addons-support.ts';
import { createCheckoutRig, seedZone, type CheckoutRig, type CheckoutShop } from './kit.ts';

let rig: CheckoutRig;
let shop: CheckoutShop;
let zoneId: string;
let item: Burger;

beforeAll(async () => {
  rig = await createCheckoutRig();
  shop = await rig.newShop();
  zoneId = await seedZone(rig, shop, { feeMinor: 1000n });
  item = await burgerVia(rig.catalog.catalog, shop.owner, { priceMinor: 4000n });
});

afterAll(async () => {
  await rig.close();
});

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return 'accepted';
}

const hold = (lines: readonly { variantId: string; quantity: number; addonOptionIds?: readonly string[]; note?: string }[]) =>
  rig.priceAndHold(shop, randomUUID(), { lines, zoneId, paymentMethod: 'manual' });

describe('the hold prices the add-ons', () => {
  it('adds the price differences of the options chosen to the variant, and keeps a copy of what was chosen', async () => {
    const quote = await hold([{ variantId: item.variantId, quantity: 2, addonOptionIds: [item.option.Large ?? '', item.option.Cheese ?? ''], note: 'well done' }]);
    const line = quote.lines[0];
    expect(line?.unitPriceMinor).toBe(4800n);
    expect(line?.lineTotalMinor).toBe(9600n);
    expect(quote.subtotalMinor).toBe(9600n);
    expect(line?.note).toBe('well done');
    expect(line?.addons?.map((a) => [a.groupNameEn, a.nameEn, a.nameAr, a.deltaMinor])).toEqual([
      ['Size', 'Large', 'كبير', 500n],
      ['Extras', 'Cheese', 'جبن', 300n],
    ]);
  });

  it('prices an option with no difference at the variant\'s price', async () => {
    const quote = await hold([{ variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Medium ?? ''] }]);
    expect(quote.lines[0]?.unitPriceMinor).toBe(4000n);
  });

  it('holds two lines of one variant that differ in their add-ons, and refuses the same line twice', async () => {
    const quote = await hold([
      { variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Medium ?? ''] },
      { variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Large ?? ''] },
    ]);
    expect(quote.lines.map((l) => l.unitPriceMinor)).toEqual([4000n, 4500n]);
    expect(
      await codeOf(
        hold([
          { variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Large ?? ''] },
          { variantId: item.variantId, quantity: 2, addonOptionIds: [item.option.Large ?? ''] },
        ]),
      ),
    ).toBe('checkout.lines_duplicate');
  });

  it('refuses a missing required group, too many choices, and an option of another product', async () => {
    expect(await codeOf(hold([{ variantId: item.variantId, quantity: 1 }]))).toBe('checkout.addon_required');
    expect(await codeOf(hold([{ variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Medium ?? '', item.option.Large ?? ''] }]))).toBe('checkout.addon_too_many');
    const other = await burgerVia(rig.catalog.catalog, shop.owner, { priceMinor: 100n });
    expect(await codeOf(hold([{ variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Medium ?? '', other.option.Cheese ?? ''] }]))).toBe('checkout.addon_unknown');
  });

  it('refuses another store\'s option', async () => {
    const stranger = await rig.newShop();
    const theirs = await burgerVia(rig.catalog.catalog, stranger.owner, { priceMinor: 100n });
    expect(await codeOf(hold([{ variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Medium ?? '', theirs.option.Cheese ?? ''] }]))).toBe('checkout.addon_unknown');
  });

  it('prices from the catalog now: a changed price difference moves the next quote', async () => {
    const own = await burgerVia(rig.catalog.catalog, shop.owner, { priceMinor: 1000n });
    const before = await hold([{ variantId: own.variantId, quantity: 1, addonOptionIds: [own.option.Medium ?? '', own.option.Egg ?? ''] }]);
    expect(before.lines[0]?.unitPriceMinor).toBe(1250n);
    const groups = await rig.catalog.catalog.getAddons(shop.owner, own.productId);
    await rig.catalog.catalog.setAddons(shop.owner, own.productId, groups.map((g) => ({ ...g, options: g.options.map((o) => (o.nameEn === 'Egg' ? { ...o, priceDeltaMinor: '900' } : o)) })));
    const after = await hold([{ variantId: own.variantId, quantity: 1, addonOptionIds: [own.option.Medium ?? '', own.option.Egg ?? ''] }]);
    expect(after.lines[0]?.unitPriceMinor).toBe(1900n);
  });
});
