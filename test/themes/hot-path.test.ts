// SCL-10 (spec 18.1): a kept store page is served with no query to the database, and what changes a page
// (a product, a theme publish, a store closing) shows on every instance within 5 seconds. Two storefront
// instances share one database and one clock; each remembers the host and the store's revision for a few
// seconds only, and that memory is all a page needs to be answered.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock, type FixedClock } from '../../src/kernel/clock.ts';
import { countStatements } from '../support/query-counter.ts';
import { seedProduct, seedVersion } from './db-seed.ts';
import { runAsApp } from './revision-kit.ts';
import { markedThemeFiles, startHarness, storeHost, type Harness } from './storefront-kit.ts';

const FRESH_WITHIN_MS = 5_000;
const PAGES = 4 * 1024 * 1024;

let clock: FixedClock;
let a: Harness;
let b: Harness;
let storeId: string;
let variantId: string;
const host = storeHost('hot-shop');

beforeAll(async () => {
  clock = createFixedClock(new Date());
  a = await startHarness({ hotPath: true, pageCacheBytes: PAGES, clock });
  b = await startHarness({ hotPath: true, pageCacheBytes: PAGES, clock, database: a.td });
  const shop = await a.seedLiveStore('hot-shop');
  storeId = shop.id;
  const oud = await seedProduct(a.td, shop.id, { handle: 'oud', titleEn: 'Genuine Oud', variants: [{ price: 12_500 }], images: [{ src: '/sample-media/oud.png' }] });
  variantId = oud.variantIds[0] ?? '';
}, 120_000);

afterAll(async () => {
  await b.close();
  await a.close();
});

/** Both instances, asked in turn, as a load balancer would. */
async function bothSee(path: string): Promise<readonly [string, string]> {
  return [(await a.get(host, path)).body, (await b.get(host, path)).body];
}

describe('SCL-10: a kept page costs no query', () => {
  it.each(['/', '/products/oud'])('%s is answered from memory once it has been rendered', async (path) => {
    for (const h of [a, b]) {
      const first = await h.get(host, path);
      expect(first.statusCode).toBe(200);
      const rendered = h.calls.renders;
      const { result, statements } = await countStatements(() => h.get(host, path));
      expect(statements, statements.join('\n')).toHaveLength(0);
      expect(result.body).toBe(first.body);
      expect(h.calls.renders).toBe(rendered);
    }
  });

  it('answers an unknown host from memory too, and only looks again after its time is up', async () => {
    const unknown = storeHost('hot-nobody');
    expect((await a.get(unknown, '/')).statusCode).toBe(404);
    const { statements } = await countStatements(() => a.get(unknown, '/'));
    expect(statements).toHaveLength(0);

    await a.seedLiveStore('hot-nobody');
    clock.advance(FRESH_WITHIN_MS);
    expect((await a.get(unknown, '/')).statusCode).toBe(200);
  });

  it('shares one render between requests that ask for the same page at the same moment', async () => {
    await runAsApp(a.td, storeId, 'UPDATE catalog_variants SET price_amount = 12501 WHERE id = $1', [variantId]);
    clock.advance(FRESH_WITHIN_MS);
    const before = a.calls.renders;
    const answers = await Promise.all(Array.from({ length: 8 }, () => a.get(host, '/products/oud')));
    expect(new Set(answers.map((answer) => answer.body)).size).toBe(1);
    expect(a.calls.renders - before).toBe(1);
  });
});

describe('SCL-10: a change shows on every instance within 5 seconds', () => {
  it('a changed price', async () => {
    const [seenA, seenB] = await bothSee('/products/oud');
    expect(seenA).toContain('125.01');
    expect(seenB).toContain('125.01');

    await runAsApp(a.td, storeId, 'UPDATE catalog_variants SET price_amount = 99900 WHERE id = $1', [variantId]);
    // Until the memory ages a page may be the old one: this is what makes the run above free.
    expect((await b.get(host, '/products/oud')).body).toContain('125.01');

    clock.advance(FRESH_WITHIN_MS);
    for (const body of await bothSee('/products/oud')) expect(body).toContain('999.00');
  });

  it('a published theme', async () => {
    await bothSee('/');
    await a.td.admin.query(`UPDATE theme_versions SET status = 'superseded' WHERE store_id = $1 AND status = 'published'`, [storeId]);
    await seedVersion(a.td, storeId, { final: 'published', files: await markedThemeFiles('second') });

    clock.advance(FRESH_WITHIN_MS);
    for (const body of await bothSee('/')) expect(body).toContain('data-version="second"');
  });

  it('a store that is closed', async () => {
    expect((await a.get(host, '/')).statusCode).toBe(200);
    expect((await b.get(host, '/')).statusCode).toBe(200);
    await a.td.admin.query(`UPDATE stores SET status = 'closed', closed_at = now() WHERE id = $1`, [storeId]);

    clock.advance(FRESH_WITHIN_MS);
    expect((await a.get(host, '/')).statusCode).toBe(410);
    expect((await b.get(host, '/')).statusCode).toBe(410);
  });
});
