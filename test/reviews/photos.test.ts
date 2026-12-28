// REV-4 (spec 18.15): photos pass the media upload's checks and are written afresh, at most three, and their files go with
// the review.
import { buffer } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { picture, startReviews, type ReviewsKit, type Shop } from './kit.ts';
import { jobsOf } from '../../src/compose/feature.ts';

let kit: ReviewsKit;
let shop: Shop;

beforeAll(async () => {
  kit = await startReviews();
  shop = await kit.pages.shop();
});
afterAll(async () => {
  await kit.close();
});

async function ready(): Promise<{ readonly path: string; readonly lineId: string; readonly orderId: string }> {
  const bought = await kit.buy(shop);
  await kit.deliver(shop, bought.orderId);
  return { path: await kit.linkPath(shop, bought.orderId), ...bought };
}

const photo = async (red: number, type = 'image/jpeg'): Promise<{ name: string; type: string; bytes: Uint8Array }> => ({ name: `p${red}.jpg`, type, bytes: await picture(red) });
const media = (): Promise<{ id: string }[]> => kit.query('SELECT id FROM media_objects WHERE store_id = $1', [shop.storeId]);

describe('REV-4: photos', () => {
  it('keeps them as the media module writes them: no metadata, and the review holds their addresses', async () => {
    const { path, lineId, orderId } = await ready();
    expect((await kit.send(path, { line: lineId, photos: [await photo(10), await photo(20)] })).statusCode).toBe(200);
    const rows = await kit.query<{ src: string; media_id: string }>('SELECT p.src, p.media_id FROM review_photos p JOIN product_reviews r ON r.id = p.review_id WHERE r.order_id = $1 ORDER BY p.position', [orderId]);
    expect(rows).toHaveLength(2);
    const opened = await kit.media.open(shop.storeId, rows[0]?.media_id ?? '');
    const stored = await buffer(opened!.stream);
    expect(stored.includes('secret-place')).toBe(false);
    expect(rows[0]?.src).toContain(rows[0]?.media_id ?? 'x');
  });

  it('refuses a fourth photo, a file that is not a picture and a picture over the size limit, keeping nothing', async () => {
    const { path, lineId, orderId } = await ready();
    const before = (await media()).length;
    expect((await kit.send(path, { line: lineId, photos: [await photo(1), await photo(2), await photo(3), await photo(4)] })).statusCode).toBe(400);
    expect((await kit.send(path, { line: lineId, photos: [{ name: 'x.svg', type: 'image/svg+xml', bytes: Buffer.from('<svg/>') }] })).statusCode).toBe(400);
    expect((await kit.send(path, { line: lineId, photos: [{ name: 'x.jpg', type: 'image/jpeg', bytes: Buffer.from('not a picture') }] })).statusCode).toBe(400);
    expect((await kit.send(path, { line: lineId, photos: [{ name: 'big.jpg', type: 'image/jpeg', bytes: Buffer.alloc(2 * 1024 * 1024 + 10, 1) }] })).statusCode).toBe(400);
    expect((await media()).length).toBe(before);
    expect(await kit.query('SELECT 1 FROM product_reviews WHERE order_id = $1', [orderId])).toEqual([]);
  });

  it('deletes the files of a review that is removed, by the job', async () => {
    const { path, lineId, orderId } = await ready();
    await kit.send(path, { line: lineId, photos: [await photo(90)] });
    const [made] = await kit.query<{ id: string; media_id: string }>('SELECT r.id, p.media_id FROM product_reviews r JOIN review_photos p ON p.review_id = r.id WHERE r.order_id = $1', [orderId]);
    await kit.m27b.reviews.remove(shop.owner, made?.id ?? '');
    expect(await kit.media.open(shop.storeId, made?.media_id ?? '')).toBeDefined();
    for (const job of jobsOf(kit.m27b.features)) await job.run();
    expect(await kit.media.open(shop.storeId, made?.media_id ?? '')).toBeUndefined();
    expect(await kit.query('SELECT 1 FROM review_photo_purge WHERE store_id = $1', [shop.storeId])).toEqual([]);
  });
});
