// The pictures of a product (gap 1 of the panel's report): attach a stored picture by its media id, put them
// in order, say what each shows in Arabic and English, take one off. Only a picture of the same store may be
// attached; what the storefront reads (src, size, alt, order) is the media host's address, written when the
// picture is attached.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { mediaUrl } from '../../src/modules/media/index.ts';
import { MEDIA_URLS, actorWith, addPicture, createCatalogRig, makeShop, viewRows, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let shop: Shop;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return 'no error';
}

async function newProduct(handle: string) {
  return rig.catalog.createProduct(shop.owner, { titleEn: handle, handle });
}

describe('attaching a picture', () => {
  it('a new product has no pictures; one attached goes last, with the media host address and the size of the file', async () => {
    const product = await newProduct('img-attach');
    expect(product.images).toEqual([]);
    const first = await addPicture(rig, shop.storeId);
    const second = await addPicture(rig, shop.storeId);
    await rig.catalog.attachImage(shop.owner, product.id, { mediaId: first.id });
    const after = await rig.catalog.attachImage(shop.owner, product.id, { mediaId: second.id, altAr: 'منظر أمامي', altEn: 'Front view' });
    expect(after.images.map((i) => i.mediaId)).toEqual([first.id, second.id]);
    expect(after.images.map((i) => i.position)).toEqual([0, 1]);
    expect(after.images[0]).toMatchObject({ src: mediaUrl(MEDIA_URLS, shop.storeId, first), width: 640, height: 480, altAr: '', altEn: '' });
    expect(after.images[1]).toMatchObject({ altAr: 'منظر أمامي', altEn: 'Front view' });
    // And a fresh read gives the same.
    expect((await rig.catalog.getProduct(shop.owner, product.id)).images).toEqual(after.images);
  });

  it('refuses a picture twice on one product, but not on two', async () => {
    const a = await newProduct('img-twice-a');
    const b = await newProduct('img-twice-b');
    const picture = await addPicture(rig, shop.storeId);
    await rig.catalog.attachImage(shop.owner, a.id, { mediaId: picture.id });
    expect(await codeOf(rig.catalog.attachImage(shop.owner, a.id, { mediaId: picture.id }))).toBe('catalog.image_already_attached');
    expect((await rig.catalog.attachImage(shop.owner, b.id, { mediaId: picture.id })).images).toHaveLength(1);
  });

  it('refuses a picture of another store as not found, a font as not an image, and an id that is no id', async () => {
    const product = await newProduct('img-foreign');
    const other = await makeShop(rig);
    const foreign = await addPicture(rig, other.storeId);
    const font = await addPicture(rig, shop.storeId, 'font');
    expect(await codeOf(rig.catalog.attachImage(shop.owner, product.id, { mediaId: foreign.id }))).toBe('catalog.media_not_found');
    expect(await codeOf(rig.catalog.attachImage(shop.owner, product.id, { mediaId: randomUUID() }))).toBe('catalog.media_not_found');
    expect(await codeOf(rig.catalog.attachImage(shop.owner, product.id, { mediaId: 'not-an-id' }))).toBe('catalog.media_not_found');
    expect(await codeOf(rig.catalog.attachImage(shop.owner, product.id, { mediaId: font.id }))).toBe('catalog.media_not_image');
    expect((await rig.catalog.getProduct(shop.owner, product.id)).images).toEqual([]);
  });

  it('the database itself refuses a picture row that points at another store\'s file', async () => {
    const product = await newProduct('img-db-floor');
    const other = await makeShop(rig);
    const foreign = await addPicture(rig, other.storeId);
    await expect(
      rig.stores.td.admin.query(
        `INSERT INTO catalog_product_images (store_id, id, product_id, position, src, width, height, media_id) VALUES ($1, $2, $3, 0, 'https://x.test/a.png', 1, 1, $4)`,
        [shop.storeId, randomUUID(), product.id, foreign.id],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('holds twenty pictures at most', async () => {
    const product = await newProduct('img-limit');
    for (let n = 0; n < 20; n += 1) await rig.catalog.attachImage(shop.owner, product.id, { mediaId: (await addPicture(rig, shop.storeId)).id });
    const extra = await addPicture(rig, shop.storeId);
    const error = await rig.catalog.attachImage(shop.owner, product.id, { mediaId: extra.id }).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'limit', code: 'catalog.images_limit', details: { max: 20 } });
  });

  it('two attached at the same moment both land, one after the other', async () => {
    const product = await newProduct('img-race');
    const pictures = await Promise.all([addPicture(rig, shop.storeId), addPicture(rig, shop.storeId), addPicture(rig, shop.storeId)]);
    await Promise.all(pictures.map((p) => rig.catalog.attachImage(shop.owner, product.id, { mediaId: p.id })));
    const after = await rig.catalog.getProduct(shop.owner, product.id);
    expect(after.images.map((i) => i.position)).toEqual([0, 1, 2]);
    expect(new Set(after.images.map((i) => i.mediaId))).toEqual(new Set(pictures.map((p) => p.id)));
  });

  it('the same picture attached twice at the same moment is one row and one refusal', async () => {
    const product = await newProduct('img-race-same');
    const picture = await addPicture(rig, shop.storeId);
    const results = await Promise.allSettled([
      rig.catalog.attachImage(shop.owner, product.id, { mediaId: picture.id }),
      rig.catalog.attachImage(shop.owner, product.id, { mediaId: picture.id }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await rig.catalog.getProduct(shop.owner, product.id)).images).toHaveLength(1);
  });

  it('an alt text is at most 300 characters', async () => {
    const product = await newProduct('img-alt-long');
    const picture = await addPicture(rig, shop.storeId);
    expect(await codeOf(rig.catalog.attachImage(shop.owner, product.id, { mediaId: picture.id, altEn: 'x'.repeat(301) }))).toBe('catalog.text_too_long');
    expect((await rig.catalog.attachImage(shop.owner, product.id, { mediaId: picture.id, altEn: 'x'.repeat(300) })).images).toHaveLength(1);
  });
});

/** A new product with three pictures attached. */
async function withThree(handle: string) {
  const product = await newProduct(handle);
  const pictures = [await addPicture(rig, shop.storeId), await addPicture(rig, shop.storeId), await addPicture(rig, shop.storeId)];
  let view = product;
  for (const p of pictures) view = await rig.catalog.attachImage(shop.owner, product.id, { mediaId: p.id });
  return view;
}

describe('the alt text, the order and taking one off', () => {
  it('changes the alt text in either language and leaves the other alone', async () => {
    const view = await withThree('img-alt');
    const image = view.images[1];
    if (image === undefined) throw new Error('no image');
    const one = await rig.catalog.updateImage(shop.owner, view.id, image.id, { altAr: 'الأول' });
    expect(one.images[1]).toMatchObject({ altAr: 'الأول', altEn: '' });
    const two = await rig.catalog.updateImage(shop.owner, view.id, image.id, { altEn: 'Second' });
    expect(two.images[1]).toMatchObject({ altAr: 'الأول', altEn: 'Second' });
    expect(two.images.map((i) => i.id)).toEqual(view.images.map((i) => i.id));
    expect(await codeOf(rig.catalog.updateImage(shop.owner, view.id, randomUUID(), { altEn: 'x' }))).toBe('catalog.image_not_found');
  });

  it('puts the pictures in the order given, which must name every picture once', async () => {
    const view = await withThree('img-order');
    const [a, b, c] = view.images.map((i) => i.id);
    if (a === undefined || b === undefined || c === undefined) throw new Error('no images');
    const moved = await rig.catalog.reorderImages(shop.owner, view.id, [c, a, b]);
    expect(moved.images.map((i) => i.id)).toEqual([c, a, b]);
    expect(moved.images.map((i) => i.position)).toEqual([0, 1, 2]);
    expect(await codeOf(rig.catalog.reorderImages(shop.owner, view.id, [a, b]))).toBe('catalog.images_order_invalid');
    expect(await codeOf(rig.catalog.reorderImages(shop.owner, view.id, [a, b, b]))).toBe('catalog.images_order_invalid');
    expect(await codeOf(rig.catalog.reorderImages(shop.owner, view.id, [a, b, randomUUID()]))).toBe('catalog.images_order_invalid');
    expect((await rig.catalog.getProduct(shop.owner, view.id)).images.map((i) => i.id)).toEqual([c, a, b]);
  });

  it('takes one off and closes the gap in the order; the same picture may then be attached again', async () => {
    const view = await withThree('img-detach');
    const [a, b, c] = view.images;
    if (a === undefined || b === undefined || c === undefined) throw new Error('no images');
    const after = await rig.catalog.detachImage(shop.owner, view.id, b.id);
    expect(after.images.map((i) => [i.id, i.position])).toEqual([[a.id, 0], [c.id, 1]]);
    expect(await codeOf(rig.catalog.detachImage(shop.owner, view.id, b.id))).toBe('catalog.image_not_found');
    const again = await rig.catalog.attachImage(shop.owner, view.id, { mediaId: b.mediaId ?? '' });
    expect(again.images.map((i) => i.position)).toEqual([0, 1, 2]);
    expect(again.images.at(-1)?.mediaId).toBe(b.mediaId);
  });

  it('every change raises the version of the product and writes product.changed', async () => {
    const product = await newProduct('img-events');
    const picture = await addPicture(rig, shop.storeId);
    const attached = await rig.catalog.attachImage(shop.owner, product.id, { mediaId: picture.id });
    const image = attached.images[0];
    if (image === undefined) throw new Error('no image');
    const altered = await rig.catalog.updateImage(shop.owner, product.id, image.id, { altEn: 'x' });
    const detached = await rig.catalog.detachImage(shop.owner, product.id, image.id);
    expect([product.version, attached.version, altered.version, detached.version]).toEqual([1, 2, 3, 4]);
    const events = await rig.stores.td.admin.query<{ entity_version: number }>(
      `SELECT entity_version FROM outbox_events WHERE store_id = $1 AND type = 'product.changed' AND entity_id = $2 ORDER BY entity_version`,
      [shop.storeId, product.id],
    );
    expect(events.rows.map((e) => e.entity_version)).toEqual([1, 2, 3, 4]);
  });

  it('a picture that is taken out of the media library leaves the product with it', async () => {
    const product = await newProduct('img-media-removed');
    const keep = await addPicture(rig, shop.storeId);
    const gone = await addPicture(rig, shop.storeId);
    await rig.catalog.attachImage(shop.owner, product.id, { mediaId: gone.id });
    await rig.catalog.attachImage(shop.owner, product.id, { mediaId: keep.id });
    await rig.media.remove(shop.storeId, gone.id);
    expect((await rig.catalog.getProduct(shop.owner, product.id)).images.map((i) => i.mediaId)).toEqual([keep.id]);
  });
});

describe('who may, and which store', () => {
  it('a reader sees the pictures and cannot change them; another store\'s product is not found', async () => {
    const product = await newProduct('img-who');
    const picture = await addPicture(rig, shop.storeId);
    const reader = actorWith(shop, ['read_products']);
    expect(await codeOf(rig.catalog.attachImage(reader, product.id, { mediaId: picture.id }))).toBe('actor.scope_missing');
    expect(await codeOf(rig.catalog.attachImage(undefined, product.id, { mediaId: picture.id }))).toBe('actor.missing');
    const other = await makeShop(rig);
    const theirs = await addPicture(rig, other.storeId);
    expect(await codeOf(rig.catalog.attachImage(other.owner, product.id, { mediaId: theirs.id }))).toBe('catalog.product_not_found');
    const attached = await rig.catalog.attachImage(shop.owner, product.id, { mediaId: picture.id });
    const image = attached.images[0];
    if (image === undefined) throw new Error('no image');
    expect((await rig.catalog.getProduct(reader, product.id)).images).toHaveLength(1);
    expect(await codeOf(rig.catalog.updateImage(reader, product.id, image.id, { altEn: 'x' }))).toBe('actor.scope_missing');
    expect(await codeOf(rig.catalog.reorderImages(reader, product.id, [image.id]))).toBe('actor.scope_missing');
    expect(await codeOf(rig.catalog.detachImage(reader, product.id, image.id))).toBe('actor.scope_missing');
    expect(await codeOf(rig.catalog.detachImage(other.owner, product.id, image.id))).toBe('catalog.product_not_found');
  });
});

describe('what the storefront reads', () => {
  it('a published product shows its pictures in order with the media host address, the size and the alt text', async () => {
    const product = await newProduct('img-storefront');
    await rig.catalog.setOptions(shop.owner, product.id, []);
    await rig.catalog.generateVariants(shop.owner, product.id, { priceMinor: '100' });
    const first = await addPicture(rig, shop.storeId);
    const second = await addPicture(rig, shop.storeId);
    await rig.catalog.attachImage(shop.owner, product.id, { mediaId: first.id, altAr: 'ا', altEn: 'a' });
    const view = await rig.catalog.attachImage(shop.owner, product.id, { mediaId: second.id });
    const ids = view.images.map((i) => i.id);
    await rig.catalog.reorderImages(shop.owner, product.id, [ids[1] ?? '', ids[0] ?? '']);
    await rig.catalog.publishProduct(shop.owner, product.id);
    const rows = await viewRows<{ src: string; alt_ar: string; alt_en: string; width: number; height: number }>(
      rig,
      shop.storeId,
      'SELECT src, alt_ar, alt_en, width, height FROM pub_catalog_product_images WHERE product_id = $1 ORDER BY position, id',
      [product.id],
    );
    expect(rows).toEqual([
      { src: mediaUrl(MEDIA_URLS, shop.storeId, second), alt_ar: '', alt_en: '', width: 640, height: 480 },
      { src: mediaUrl(MEDIA_URLS, shop.storeId, first), alt_ar: 'ا', alt_en: 'a', width: 640, height: 480 },
    ]);
  });
});
