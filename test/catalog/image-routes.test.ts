// The picture routes of a product, asked over HTTP against the real use cases: attach (201), alt text, order,
// take off, and the answers a panel reads (the product, with its pictures).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { catalogRoutes } from '../../src/modules/catalog/http/catalog-routes.ts';
import { CATALOG_MESSAGES } from '../../src/modules/catalog/http/messages.ts';
import { createFixture, type Fixture } from '../support/http-fixture.ts';
import { addPicture, createCatalogRig, makeShop, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let fx: Fixture;
let shop: Shop;
let token: string;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
  fx = await createFixture({
    bare: true,
    extra: [catalogRoutes({ catalog: rig.catalog })],
    server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, CATALOG_MESSAGES)) },
  });
  token = fx.join({ kind: 'account', id: shop.owner.id }, shop.owner);
});

afterAll(async () => {
  await fx.server.close();
  await rig.stores.td.drop();
});

const Image = z.object({ id: z.string(), mediaId: z.string().nullable(), position: z.number(), src: z.string(), altAr: z.string(), altEn: z.string(), width: z.number(), height: z.number() });
const Product = z.object({ id: z.string(), version: z.number(), images: z.array(Image) });

async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: object, headers: Record<string, string> = {}, as = token) {
  const response = await fx.server.app.inject({
    method,
    url: `/v1/stores/${shop.storeId}${path}`,
    headers: { authorization: `Bearer ${as}`, ...headers },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.body === '' ? undefined : (JSON.parse(response.body) as unknown) };
}

describe('the picture routes', () => {
  it('attach, alt text, order and detach, each answering the product with its pictures', async () => {
    const created = Product.parse((await call('POST', '/catalog/products', { titleEn: 'Pics', handle: 'pics' })).body);
    const [one, two] = [await addPicture(rig, shop.storeId), await addPicture(rig, shop.storeId)];
    const attached = await call('POST', `/catalog/products/${created.id}/images`, { mediaId: one.id, altEn: 'One' });
    expect(attached.status).toBe(201);
    const withOne = Product.parse(attached.body);
    expect(withOne.images).toHaveLength(1);
    const withTwo = Product.parse((await call('POST', `/catalog/products/${created.id}/images`, { mediaId: two.id })).body);
    const [a, b] = withTwo.images.map((i) => i.id);
    expect(withTwo.images.map((i) => i.position)).toEqual([0, 1]);

    const altered = await call('PATCH', `/catalog/products/${created.id}/images/${b ?? ''}`, { altAr: 'الثانية' });
    expect(altered.status).toBe(200);
    expect(Product.parse(altered.body).images[1]).toMatchObject({ altAr: 'الثانية', altEn: '' });

    const moved = Product.parse((await call('PUT', `/catalog/products/${created.id}/images/order`, { imageIds: [b, a] })).body);
    expect(moved.images.map((i) => i.id)).toEqual([b, a]);

    const removed = await call('DELETE', `/catalog/products/${created.id}/images/${b ?? ''}`);
    expect(removed.status).toBe(200);
    expect(Product.parse(removed.body).images.map((i) => [i.id, i.position])).toEqual([[a, 0]]);
    expect(Product.parse((await call('GET', `/catalog/products/${created.id}`)).body).images).toHaveLength(1);
  });

  it('refuses in the caller\'s language: a picture of another store, a font, an order that misses a picture', async () => {
    const created = Product.parse((await call('POST', '/catalog/products', { titleEn: 'Refused', handle: 'refused-pics' })).body);
    const other = await makeShop(rig);
    const foreign = await addPicture(rig, other.storeId);
    const font = await addPicture(rig, shop.storeId, 'font');
    const mine = await addPicture(rig, shop.storeId);
    const notFound = await call('POST', `/catalog/products/${created.id}/images`, { mediaId: foreign.id }, { 'accept-language': 'ar' });
    expect(notFound.status).toBe(404);
    expect(notFound.body).toMatchObject({ code: 'catalog.media_not_found', message: CATALOG_MESSAGES.ar['catalog.media_not_found'] });
    const notImage = await call('POST', `/catalog/products/${created.id}/images`, { mediaId: font.id }, { 'accept-language': 'en' });
    expect(notImage.body).toMatchObject({ code: 'catalog.media_not_image', message: CATALOG_MESSAGES.en['catalog.media_not_image'] });
    await call('POST', `/catalog/products/${created.id}/images`, { mediaId: mine.id });
    expect((await call('POST', `/catalog/products/${created.id}/images`, { mediaId: mine.id })).status).toBe(409);
    expect((await call('PUT', `/catalog/products/${created.id}/images/order`, { imageIds: [] })).body).toMatchObject({ code: 'catalog.images_order_invalid' });
    expect((await call('DELETE', `/catalog/products/${created.id}/images/${randomUUID()}`)).body).toMatchObject({ code: 'catalog.image_not_found' });
  });

  it('is strict about the body, and a reader may look but not change', async () => {
    const created = Product.parse((await call('POST', '/catalog/products', { titleEn: 'Strict', handle: 'strict-pics' })).body);
    const mine = await addPicture(rig, shop.storeId);
    expect((await call('POST', `/catalog/products/${created.id}/images`, { mediaId: mine.id, colour: 'red' })).status).toBe(400);
    expect((await call('POST', `/catalog/products/${created.id}/images`, {})).status).toBe(400);
    expect((await call('PUT', `/catalog/products/${created.id}/images/order`, { imageIds: 'x' })).status).toBe(400);
    expect((await call('PATCH', `/catalog/products/${created.id}/images/${randomUUID()}`, { altEn: 5 })).status).toBe(400);
    const reader = fx.join({ kind: 'account', id: randomUUID() }, { kind: 'staff', id: randomUUID(), storeId: shop.storeId, scopes: new Set(['read_products']) });
    expect((await call('POST', `/catalog/products/${created.id}/images`, { mediaId: mine.id }, {}, reader)).status).toBe(403);
    expect((await call('GET', `/catalog/products/${created.id}`, undefined, {}, reader)).status).toBe(200);
  });
});
