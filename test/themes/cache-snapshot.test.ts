// THM-13 (spec 11.6): a read that happens during a write never stores a page
// with the old price under the new counter. The page is stored under the
// revision read BEFORE its data (the head's snapshot comes first, the render's
// data after), so the worst a race can do is store a page under a counter that
// is already behind: nobody asks for that key again. Each case holds the render
// at the exact point where the write lands.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RenderResult, Renderer } from '../../src/modules/themes/domain/render-types.ts';
import { seedProduct } from './db-seed.ts';
import { revisionOf, runAsApp } from './revision-kit.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

let h: Harness;
let shopId: string;
let variantId: string;
/** What to do just before the real render (`before`) and just after it returned its page (`after`). */
let before: (() => Promise<void>) | undefined;
let after: (() => Promise<void>) | undefined;
const host = storeHost('snap-shop');

const setPrice = (amount: number): Promise<void> => runAsApp(h.td, shopId, 'UPDATE catalog_variants SET price_amount = $2 WHERE id = $1', [variantId, amount]);

beforeAll(async () => {
  h = await startHarness({
    pageCacheBytes: 4 * 1024 * 1024,
    wrapRenderer: (real): Renderer => ({
      async render(request): Promise<RenderResult> {
        await before?.();
        const result = await real.render(request);
        await after?.();
        return result;
      },
      close: () => real.close(),
    }),
  });
  const shop = await h.seedLiveStore('snap-shop');
  shopId = shop.id;
  const oud = await seedProduct(h.td, shop.id, { handle: 'oud', variants: [{ price: 10_000 }] });
  variantId = oud.variantIds[0] ?? '';
});

afterAll(async () => {
  await h.close();
});

describe('THM-13: a read during a write', () => {
  it('a price that changes after the page was read is not kept under the new revision', async () => {
    await setPrice(10_000);
    after = () => setPrice(20_000);
    const racing = await h.get(host, '/products/oud');
    after = undefined;
    expect(racing.body).toContain('100.00');

    // The write has committed: the next page must be the new one, not the stored old one.
    const next = await h.get(host, '/products/oud');
    expect(next.body).toContain('200.00');
    expect(next.body).not.toContain('100.00');
  });

  it('a price that changes before the data was read can only be kept under an older revision', async () => {
    await setPrice(30_000);
    const revisionAtRead = await revisionOf(h.td, shopId);
    before = () => setPrice(40_000);
    const racing = await h.get(host, '/products/oud');
    before = undefined;
    expect(racing.body).toContain('400.00');
    expect(await revisionOf(h.td, shopId)).toBeGreaterThan(revisionAtRead);

    const next = await h.get(host, '/products/oud');
    expect(next.body).toContain('400.00');
  });

  it('a stream of writes with readers in between never leaves a page older than the last write', async () => {
    const seen: number[] = [];
    for (let round = 1; round <= 12; round += 1) {
      const amount = 50_000 + round * 100;
      after = round % 2 === 0 ? () => setPrice(amount + 50) : undefined;
      await setPrice(amount);
      const racing = h.get(host, '/products/oud');
      const reader = h.get(host, '/products/oud');
      await Promise.all([racing, reader]);
      after = undefined;
      const settled = await h.get(host, '/products/oud');
      const last = round % 2 === 0 ? amount + 50 : amount;
      expect(settled.body, `round ${round}`).toContain((last / 100).toFixed(2));
      seen.push(last);
    }
    expect(seen).toHaveLength(12);
  });
});
