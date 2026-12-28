// UPS-5 (spec 18.15): one live offer for each trigger, the most specific wins, only inside its dates, and shown once per
// order, right after it was placed.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OfferInput } from '../../src/modules/offers/index.ts';
import { startOffers, type OffersKit, type Product, type Shop } from './kit.ts';

const MINUTE = 60_000;

let kit: OffersKit;

beforeAll(async () => {
  kit = await startOffers();
});
afterAll(async () => {
  await kit.close();
});

const version = (p: Product, headline: string): { productId: string; percent: number; headlineEn: string } => ({ productId: p.productId, percent: 10, headlineEn: headline });
const views = async (orderId: string): Promise<number> => (await kit.query('SELECT 1 FROM offer_views WHERE order_id = $1', [orderId])).length;

async function collectionOf(shop: Shop, productId: string): Promise<string> {
  const made = await kit.pages.rig.catalog.catalog.createCollection(shop.owner, { titleAr: 'تصنيف', titleEn: 'Shelf', handle: `c-${productId.slice(0, 8)}` });
  await kit.pages.rig.catalog.catalog.setCollectionProducts(shop.owner, made.id, [productId]);
  return made.id;
}

describe('UPS-5: which offer', () => {
  it('takes the product over its category over any order', async () => {
    const { shop, extra } = await kit.shop();
    const category = await collectionOf(shop, shop.variant.productId);
    await kit.offer(shop, extra, { versions: [version(extra, 'for anyone')] });
    expect(await kit.page(await kit.order(shop))).toContain('for anyone');
    await kit.offer(shop, extra, { trigger: { kind: 'category', id: category }, versions: [version(extra, 'for the shelf')] });
    expect(await kit.page(await kit.order(shop))).toContain('for the shelf');
    await kit.offer(shop, extra, { trigger: { kind: 'product', id: shop.variant.productId }, versions: [version(extra, 'for the shirt')] });
    const page = await kit.page(await kit.order(shop));
    expect(page).toContain('for the shirt');
    expect(page).not.toContain('for the shelf');
  });

  it('refuses a second live offer for the same trigger', async () => {
    const { shop, extra } = await kit.shop();
    await kit.offer(shop, extra);
    await expect(kit.offer(shop, extra)).rejects.toMatchObject({ code: 'offers.trigger_taken' });
  });

  it('is not shown outside its dates, when paused, or for a product already in the order', async () => {
    const { shop, extra } = await kit.shop();
    const now = kit.pages.rig.clock.now().getTime();
    const later = await kit.offer(shop, extra, { startsAt: new Date(now + 60 * MINUTE).toISOString(), versions: [version(extra, 'not yet')] });
    expect(await kit.page(await kit.order(shop))).not.toContain('not yet');
    await kit.m27b.offers.pause(shop.owner, later);
    const paused = await kit.offer(shop, extra, { versions: [version(extra, 'paused one')] });
    await kit.m27b.offers.pause(shop.owner, paused);
    expect(await kit.page(await kit.order(shop))).not.toContain('paused one');
    await kit.offer(shop, extra, { versions: [{ productId: shop.variant.productId, percent: 10, headlineEn: 'the same again' }] });
    expect(await kit.page(await kit.order(shop))).not.toContain('the same again');
  });

  it('counts a view once for an order however often the page is loaded, and offers nothing after half an hour', async () => {
    const { shop, extra } = await kit.shop();
    await kit.offer(shop, extra);
    const placed = await kit.order(shop);
    const late = await kit.order(shop);
    await kit.page(placed);
    await kit.page(placed, 'ar');
    expect(await views(placed.orderId)).toBe(1);
    kit.pages.rig.clock.advance(31 * MINUTE);
    expect(await kit.page(late)).not.toContain('Add this');
    expect(await views(late.orderId)).toBe(0);
  });

  it('refuses what cannot be an offer', async () => {
    const { shop, extra } = await kit.shop();
    const create = (input: Partial<OfferInput>): Promise<unknown> => kit.m27b.offers.create(shop.owner, { name: 'x', trigger: { kind: 'any' }, versions: [version(extra, 'h')], ...input });
    await expect(create({ versions: [{ productId: extra.productId, percent: 91 }] })).rejects.toMatchObject({ code: 'offers.percent_invalid' });
    await expect(create({ versions: [] })).rejects.toMatchObject({ code: 'offers.versions_invalid' });
    await expect(create({ versions: [{ productId: '00000000-0000-4000-8000-000000000000', percent: 10 }] })).rejects.toMatchObject({ code: 'offers.product_unknown' });
  });
});
