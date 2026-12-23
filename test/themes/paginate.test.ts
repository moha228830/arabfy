// THM-15 (spec 11.3, 11.6, 16): a collection of two thousand products is shown
// 48 to the page with `{% paginate %}`, inside the time a page may take. The
// reading is paged in SQL: a page costs the rows of the page, not the rows of
// the collection, and no reading slices a big list in memory.
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIMITS } from '../../src/modules/themes/domain/contract.ts';
import { createCatalog } from '../../src/modules/themes/infra/data/postgres-catalog.ts';
import { createFieldDecoder } from '../../src/modules/themes/infra/data/postgres-fields.ts';
import { createProfile } from '../../src/modules/themes/infra/data/postgres-profile.ts';
import { openRenderSession, type RenderSession } from '../../src/modules/themes/infra/data/render-session.ts';
import type { ThemeSource } from '../../src/modules/themes/domain/render-types.ts';
import { seedCollection } from './db-seed.ts';
import { baseThemeFiles, startHarness, storeHost, type Harness } from './storefront-kit.ts';

const PRODUCTS = 2000;
const PAGE = 48;
/** The spec's target for a store page rendered by the server (section 16), p95. */
const SERVER_PAGE_MS = 200;

let h: Harness;
let storeId: string;
let host: string;

/** The base theme with its collection page showing 48 to the page, the size the contract allows. */
async function wideTheme(): Promise<ThemeSource> {
  const files = await baseThemeFiles();
  const main = files['sections/main-collection.liquid'] ?? '';
  expect(main).toContain('paginate collection.products by 12');
  return { ...files, 'sections/main-collection.liquid': main.replace('paginate collection.products by 12', `paginate collection.products by ${PAGE}`) };
}

beforeAll(async () => {
  h = await startHarness({ poolSize: 2 });
  const store = await h.seedLiveStore('big-shop', { files: await wideTheme() });
  storeId = store.id;
  host = storeHost('big-shop');
  // Two thousand published products with a variant and a picture each, in one collection and in one statement apiece.
  await h.td.admin.query(
    `INSERT INTO catalog_products (store_id, id, handle, status, title_ar, title_en, created_at)
     SELECT $1, gen_random_uuid(), 'item-' || lpad(n::text, 4, '0'), 'active', 'منتج ' || n, 'Item ' || n, now() - make_interval(secs => n)
       FROM generate_series(1, $2::int) AS n`,
    [storeId, PRODUCTS],
  );
  await h.td.admin.query(
    `INSERT INTO catalog_variants (store_id, id, product_id, position, price_amount, available)
     SELECT store_id, gen_random_uuid(), id, 0, 1500, 5 FROM catalog_products WHERE store_id = $1`,
    [storeId],
  );
  await h.td.admin.query(
    `INSERT INTO catalog_product_images (store_id, id, product_id, position, src, width, height)
     SELECT store_id, gen_random_uuid(), id, 0, '/sample-media/x.png', 800, 600 FROM catalog_products WHERE store_id = $1`,
    [storeId],
  );
  await seedCollection(h.td, storeId, { handle: 'big' });
  await h.td.admin.query(
    `INSERT INTO catalog_collection_products (store_id, collection_id, product_id, position)
     SELECT p.store_id, c.id, p.id, 0 FROM catalog_products p JOIN catalog_collections c ON c.store_id = p.store_id AND c.handle = 'big' WHERE p.store_id = $1`,
    [storeId],
  );
}, 60_000);

afterAll(async () => {
  await h.close();
});

const cards = (html: string): number => html.split('class="card"').length - 1;
const pageLinks = (html: string): number => (html.match(/<a [^>]*href="[^"]*\?page=\d+"/gu) ?? []).length;

describe('THM-15: 2000 products, 48 to the page', () => {
  it('shows 48 on the first page, says how many pages there are, and counts all of them', async () => {
    const res = await h.get(host, '/collections/big');
    expect(res.statusCode).toBe(200);
    expect(cards(res.body)).toBe(PAGE);
    // The base theme isolates the number for bidi text: <bdi>2000</bdi> products.
    expect(res.body).toMatch(new RegExp(`${String(PRODUCTS)}(</bdi>)? `, 'u'));
    expect(res.body).toContain('href="/collections/big?page=42"');
    expect(res.body).not.toContain('href="/collections/big?page=43"');
    expect(pageLinks(res.body)).toBeGreaterThan(1);
  });

  it('shows the products in order, a page after a page, none twice and none missing', async () => {
    const seen = new Set<string>();
    for (let page = 1; page <= 42; page += 1) {
      const res = await h.get(host, `/collections/big?page=${page}`);
      expect(res.statusCode, `page ${page}`).toBe(200);
      const expected = page < 42 ? PAGE : PRODUCTS - 41 * PAGE;
      expect(cards(res.body), `page ${page}`).toBe(expected);
      for (const handle of res.body.matchAll(/href="[^"]*\/products\/(item-\d{4})"/gu)) seen.add(handle[1] ?? '');
    }
    expect(seen.size).toBe(PRODUCTS);
  }, 60_000);

  it('shows an empty page, not an error, past the last one', async () => {
    const res = await h.get(host, '/collections/big?page=43');
    expect(res.statusCode).toBe(200);
    expect(cards(res.body)).toBe(0);
  });

  it('renders a page well inside the time a page may take, the first, a middle one and the last', async () => {
    // One request each first: the worker has the theme and the connection, as it has for every visitor but the first.
    for (const page of [1, 21, 42]) await h.get(host, `/collections/big?page=${page}`);
    for (const page of [1, 21, 42]) {
      const times: number[] = [];
      for (let i = 0; i < 9; i += 1) {
        const started = performance.now();
        const res = await h.get(host, `/collections/big?page=${page}`);
        times.push(performance.now() - started);
        expect(res.statusCode).toBe(200);
      }
      times.sort((a, b) => a - b);
      // The ceiling is the render's kill timer; the aim, over many requests, is the server target of the spec (p95 of 200 ms).
      expect(times.at(-1), `page ${page}`).toBeLessThan(LIMITS.renderTimeoutMs);
      expect(times[Math.floor(times.length / 2)], `page ${page}`).toBeLessThan(SERVER_PAGE_MS);
    }
  }, 60_000);

  it('shows 48 and no more of /collections/all as well, and keeps a size above 48 at 48', async () => {
    const files = await baseThemeFiles();
    const loose = (files['sections/main-collection.liquid'] ?? '').replace('paginate collection.products by 12', 'paginate collection.products by 500');
    const other = await h.seedLiveStore('loose-shop', { files: { ...files, 'sections/main-collection.liquid': loose } });
    await h.td.admin.query(
      `INSERT INTO catalog_products (store_id, id, handle, status, title_ar, title_en)
       SELECT $1, gen_random_uuid(), 'm-' || n, 'active', 'م ' || n, 'M ' || n FROM generate_series(1, 120) AS n`,
      [other.id],
    );
    await h.td.admin.query(
      `INSERT INTO catalog_variants (store_id, id, product_id, position, price_amount, available)
       SELECT store_id, gen_random_uuid(), id, 0, 100, 1 FROM catalog_products WHERE store_id = $1`,
      [other.id],
    );
    const res = await h.get(storeHost('loose-shop'), '/collections/all');
    expect(cards(res.body)).toBe(PAGE);
  });

  it('takes the first 48 and no more for a loop with no paginate tag', async () => {
    const files = await baseThemeFiles();
    const bare = (files['sections/main-collection.liquid'] ?? '')
      .replace('{%- paginate collection.products by 12 -%}', '')
      .replace('{%- endpaginate -%}', '')
      .replace('{%- if paginate.pages > 1 -%}', '{%- if false -%}');
    const store = await h.seedLiveStore('bare-shop', { files: { ...files, 'sections/main-collection.liquid': bare } });
    await h.td.admin.query(
      `INSERT INTO catalog_products (store_id, id, handle, status, title_ar, title_en)
       SELECT $1, gen_random_uuid(), 'b-' || n, 'active', 'ب ' || n, 'B ' || n FROM generate_series(1, 100) AS n`,
      [store.id],
    );
    await h.td.admin.query(
      `INSERT INTO catalog_variants (store_id, id, product_id, position, price_amount, available)
       SELECT store_id, gen_random_uuid(), id, 0, 100, 1 FROM catalog_products WHERE store_id = $1`,
      [store.id],
    );
    const res = await h.get(storeHost('bare-shop'), '/collections/all');
    expect(res.statusCode).toBe(200);
    expect(cards(res.body)).toBe(PAGE);
  });
});

describe('THM-15: the reading is paged in SQL', () => {
  interface Seen {
    readonly text: string;
    readonly rows: number;
  }
  let session: RenderSession;
  const seen: Seen[] = [];

  async function catalog() {
    const real = await openRenderSession({ database: h.td.name }, storeId);
    session = {
      async query<R extends pg.QueryResultRow>(text: string, values?: readonly unknown[]) {
        const result = await real.query<R>(text, values);
        seen.push({ text, rows: result.rows.length });
        return result;
      },
      close: () => real.close(),
    };
    const profile = createProfile(session);
    return createCatalog(session, 'ar', createFieldDecoder(session, 'ar', () => profile.currency()), profile, 'store');
  }

  it('reads one page of a collection of 2000 in a few statements, none of which returns more than the page', async () => {
    seen.length = 0;
    const reading = await catalog();
    const page = await reading.collectionProducts('big', { page: 21, pageSize: PAGE });
    await session.close();
    expect(page.items).toHaveLength(PAGE);
    expect(page.total).toBe(PRODUCTS);
    expect(page.page).toBe(21);
    // The ids of the page come from a statement with a limit and an offset, and the products, variants and pictures of those ids only.
    expect(seen.some((s) => /LIMIT/u.test(s.text) && /OFFSET/u.test(s.text))).toBe(true);
    expect(Math.max(...seen.map((s) => s.rows))).toBeLessThanOrEqual(PAGE);
    expect(seen.reduce((sum, s) => sum + s.rows, 0)).toBeLessThanOrEqual(PAGE * 4);
    expect(seen.length).toBeLessThanOrEqual(6);
  });

  it('does the same for all products, for a search and for the list of collections', async () => {
    for (const read of [
      (c: Awaited<ReturnType<typeof catalog>>) => c.allProducts({ page: 3, pageSize: PAGE }),
      (c: Awaited<ReturnType<typeof catalog>>) => c.search('item', { page: 5, pageSize: PAGE }),
      (c: Awaited<ReturnType<typeof catalog>>) => c.collections({ page: 1, pageSize: PAGE }),
    ]) {
      seen.length = 0;
      const page = await read(await catalog());
      await session.close();
      expect(page.items.length).toBeLessThanOrEqual(PAGE);
      expect(Math.max(...seen.map((s) => s.rows))).toBeLessThanOrEqual(PAGE);
    }
  });

  it('clamps a size of 500 to 48 before it reaches the database', async () => {
    seen.length = 0;
    const reading = await catalog();
    const page = await reading.collectionProducts('big', { page: 1, pageSize: 500 });
    await session.close();
    expect(page.items).toHaveLength(PAGE);
    expect(page.pageSize).toBe(PAGE);
    expect(Math.max(...seen.map((s) => s.rows))).toBeLessThanOrEqual(PAGE);
  });
});
