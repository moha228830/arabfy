// The Postgres StorefrontData (spec 11.3, 11.6): published data only, paginated,
// in the locale asked for, from one snapshot, over one read-only connection as
// arabfy_render that close() really releases.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIMITS } from '../../src/modules/themes/domain/contract.ts';
import type { Locale } from '../../src/modules/themes/domain/contract.ts';
import type { OpenedStorefront } from '../../src/modules/themes/infra/data/opened.ts';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import { openRenderSession } from '../../src/modules/themes/infra/data/render-session.ts';
import {
  seedCollection,
  seedContentType,
  seedEntry,
  seedPage,
  seedProduct,
  seedStore,
  type SeededStore,
} from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let a: SeededStore;
let b: SeededStore;
let big: SeededStore;
const opened: OpenedStorefront[] = [];

async function open(store: SeededStore, locale: Locale = 'ar'): Promise<OpenedStorefront> {
  const o = await openPostgresStorefrontWith({ database: td.name }, store.id, locale);
  opened.push(o);
  return o;
}

async function renderConnections(): Promise<number> {
  const r = await td.admin.query<{ n: string }>(
    `SELECT count(*) AS n FROM pg_stat_activity WHERE usename = 'arabfy_render' AND datname = $1`,
    [td.name],
  );
  return Number(r.rows[0]?.n);
}

/** The server notices a closed socket a moment later: wait for the count to settle, up to two seconds. */
async function connectionsSettleAt(expected: number): Promise<void> {
  let seen = await renderConnections();
  for (let i = 0; i < 40 && seen !== expected; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    seen = await renderConnections();
  }
  expect(seen).toBe(expected);
}

async function renderPids(): Promise<number[]> {
  const r = await td.admin.query<{ pid: number }>(
    `SELECT pid FROM pg_stat_activity WHERE usename = 'arabfy_render' AND datname = $1`,
    [td.name],
  );
  return r.rows.map((row) => row.pid);
}

const everything = (value: unknown): string => JSON.stringify(value);
const page1 = { page: 1, pageSize: 48 };

let oud: { id: string; variantIds: readonly string[] };
let perfume: string;
let branchEntry: string;

beforeAll(async () => {
  td = await createTestDatabase();
  a = await seedStore(td, 'alpha-shop', { nameAr: 'متجر ألفا', nameEn: 'Alpha Shop', currency: 'KWD', email: 'hi@alpha.test', whatsapp: '+96550000000' });
  b = await seedStore(td, 'beta-shop', { nameEn: 'Beta Shop', currency: 'SAR' });

  oud = await seedProduct(td, a.id, {
    handle: 'oud',
    titleAr: 'عُود أصلي',
    titleEn: 'Genuine Oud',
    descriptionAr: 'وصف العود',
    descriptionEn: 'About oud',
    optionNamesAr: ['الحجم'],
    optionNamesEn: ['Size'],
    fields: {
      origin: { t: 'text', ar: 'الهند', en: 'India' },
      weight: { t: 'number', v: 12.5 },
      bonus: { t: 'money', v: '2500' },
      gift: { t: 'bool', v: true },
      note: { t: 'text', ar: 'فقط بالعربية', en: '' },
      broken: { t: 'mystery', v: 1 },
      bad: 'not an object',
    },
    variants: [
      { price: 12_500, compareAt: 15_000, sku: 'OUD-S', available: 37, optionsAr: ['صغير'], optionsEn: ['Small'] },
      { price: 25_000, sku: 'OUD-L', available: 0, optionsAr: ['كبير'], optionsEn: ['Large'], titleEn: 'Large bottle' },
      { price: 9900, sku: 'OUD-U', available: null, optionsAr: ['وسط'], optionsEn: [] },
    ],
    images: [{ src: '/m/oud-1.jpg', altAr: 'عود', altEn: 'oud' }, { src: '/m/oud-2.jpg' }],
  });
  perfume = (await seedProduct(td, a.id, { handle: 'perfume', variants: [{ available: 0 }] })).id;
  await seedProduct(td, a.id, { handle: 'secret-draft', status: 'draft' });
  await seedProduct(td, a.id, { handle: 'old-archived', status: 'archived' });
  await seedProduct(td, a.id, { handle: 'no-variants', variants: [] });
  await seedProduct(td, b.id, { handle: 'oud', titleEn: 'Beta Oud', titleAr: 'عود بيتا', variants: [{ price: 1 }] });
  await seedProduct(td, b.id, { handle: 'only-beta', titleEn: 'Only Beta' });

  await seedCollection(td, a.id, { handle: 'scents', position: 2, image: '/m/scents.jpg', productIds: [perfume, oud.id], fields: { season: { t: 'text', ar: 'شتاء', en: 'Winter' } } });
  await seedCollection(td, a.id, { handle: 'first', position: 1 });
  await seedCollection(td, a.id, { handle: 'hidden', status: 'draft', productIds: [oud.id] });
  await seedCollection(td, b.id, { handle: 'beta-only', productIds: [] });

  const branchesType = await seedContentType(td, a.id, 'branches');
  await seedContentType(td, b.id, 'branches');
  const draftProduct = (await seedProduct(td, a.id, { handle: 'ref-draft', status: 'draft' })).id;
  branchEntry = await seedEntry(
    td,
    a.id,
    branchesType,
    {
      city: { t: 'text', ar: 'الكويت', en: 'Kuwait City' },
      open: { t: 'bool', v: true },
      stars: { t: 'number', v: 4 },
      photo: { t: 'image', src: '/m/branch.jpg', alt_ar: 'فرع', alt_en: 'branch', width: 640, height: 480 },
      featured: { t: 'product', id: oud.id },
      secret: { t: 'product', id: draftProduct },
      shelf: { t: 'collection', id: await seedCollection(td, a.id, { handle: 'ref-shelf', position: 9 }) },
      gone: { t: 'collection', id: await seedCollection(td, a.id, { handle: 'ref-gone', status: 'archived' }) },
      other: { t: 'product', id: (await seedProduct(td, b.id, { handle: 'b-ref' })).id },
    },
    { position: 1 },
  );
  await seedEntry(td, a.id, branchesType, { city: { t: 'text', ar: 'حولي', en: 'Hawalli' } }, { position: 0 });
  await seedEntry(td, a.id, branchesType, { city: { t: 'text', ar: 'مسودة', en: 'Draft' } }, { status: 'draft' });
  await seedPage(td, a.id, { handle: 'about' });
  await seedPage(td, a.id, { handle: 'faq', template: 'page.faq' });
  await seedPage(td, a.id, { handle: 'unreleased', status: 'draft' });

  big = await seedStore(td, 'big-shop');
  for (let i = 0; i < 60; i += 1) {
    const n = String(i).padStart(2, '0');
    await seedProduct(td, big.id, { handle: `item-${n}`, titleEn: `Item ${n}`, createdAt: `2026-01-01T00:${n}:00Z` });
  }
  await seedProduct(td, big.id, { handle: 'hidden', status: 'draft' });
});

afterAll(async () => {
  await Promise.all(opened.map((o) => o.close()));
  await td.drop();
});

describe('shop', () => {
  it('reads the profile in the locale asked for', async () => {
    const shop = await (await open(a, 'ar')).data.shop();
    expect(shop).toEqual({
      name: 'متجر ألفا',
      description: '',
      currency: 'KWD',
      locales: ['ar', 'en'],
      primaryLocale: 'ar',
      email: 'hi@alpha.test',
      phone: undefined,
      whatsapp: '+96550000000',
      taxesIncluded: false,
    });
    expect((await (await open(a, 'en')).data.shop()).name).toBe('Alpha Shop');
  });

  it("is the store's own, never another's", async () => {
    const shop = await (await open(b, 'en')).data.shop();
    expect(shop.name).toBe('Beta Shop');
    expect(shop.currency).toBe('SAR');
  });
});

describe('products', () => {
  it('a published product, in Arabic', async () => {
    const p = await (await open(a, 'ar')).data.product('oud');
    expect(p).toMatchObject({
      id: oud.id,
      handle: 'oud',
      title: 'عُود أصلي',
      description: 'وصف العود',
      options: ['الحجم'],
      available: true,
      priceMin: { amount: '9900', currency: 'KWD' },
      priceMax: { amount: '25000', currency: 'KWD' },
    });
    expect(p?.images).toEqual([
      { src: '/m/oud-1.jpg', alt: 'عود', width: 800, height: 600 },
      { src: '/m/oud-2.jpg', alt: '', width: 800, height: 600 },
    ]);
    expect(p?.variants.map((v) => ({ title: v.title, options: v.options, sku: v.sku, available: v.available }))).toEqual([
      { title: 'صغير', options: ['صغير'], sku: 'OUD-S', available: true },
      // No Arabic title for this variant, so the English one stands in for it.
      { title: 'Large bottle', options: ['كبير'], sku: 'OUD-L', available: false },
      { title: 'وسط', options: ['وسط'], sku: 'OUD-U', available: true },
    ]);
    expect(p?.variants[0]?.price).toEqual({ amount: '12500', currency: 'KWD' });
    expect(p?.variants[0]?.compareAtPrice).toEqual({ amount: '15000', currency: 'KWD' });
    expect(p?.variants[1]?.compareAtPrice).toBeUndefined();
  });

  it('the same product in English, falling back to Arabic where English is empty', async () => {
    const p = await (await open(a, 'en')).data.product('oud');
    expect(p?.title).toBe('Genuine Oud');
    expect(p?.options).toEqual(['Size']);
    expect(p?.variants.map((v) => v.title)).toEqual(['Small', 'Large bottle', 'وسط']);
    expect(p?.variants[2]?.options).toEqual(['وسط']);
    expect(p?.fields['note']).toBe('فقط بالعربية');
    expect(p?.fields['origin']).toBe('India');
  });

  it('a product whose variants are all out of stock is unavailable', async () => {
    expect((await (await open(a)).data.product('perfume'))?.available).toBe(false);
  });

  it('no stock count and no status reaches the theme, anywhere', async () => {
    const data = (await open(a)).data;
    const text = everything([await data.product('oud'), await data.allProducts(page1), await data.search('oud', page1)]);
    // 37 is the count the first variant holds; ids may contain those digits, a bare number may not.
    expect(text).not.toMatch(/[:[,]37[,\]}]/);
    expect(text).not.toMatch(/stock|inventory|quantity|"status"|track/i);
    expect(text).not.toMatch(/"available":(\d|null)/);
  });

  it('draft, archived and variant-less products and unknown handles are undefined, not errors', async () => {
    const data = (await open(a)).data;
    expect(await data.product('secret-draft')).toBeUndefined();
    expect(await data.product('old-archived')).toBeUndefined();
    expect(await data.product('no-variants')).toBeUndefined();
    expect(await data.product('nope')).toBeUndefined();
    expect(await data.product('')).toBeUndefined();
    expect(await data.product("x'; DROP TABLE catalog_products; --")).toBeUndefined();
  });

  it("another store's product is invisible, and the same handle gives each store its own", async () => {
    const mine = await (await open(a, 'en')).data.product('oud');
    const theirs = await (await open(b, 'en')).data.product('oud');
    expect(mine?.title).toBe('Genuine Oud');
    expect(theirs?.title).toBe('Beta Oud');
    expect(theirs?.priceMin.currency).toBe('SAR');
    expect(await (await open(a)).data.product('only-beta')).toBeUndefined();
    expect(await (await open(b)).data.product('perfume')).toBeUndefined();
  });

  it('custom fields: typed, localised, and unknown or malformed ones left out', async () => {
    const f = (await (await open(a, 'ar')).data.product('oud'))?.fields;
    expect(f).toEqual({
      origin: 'الهند',
      weight: 12.5,
      bonus: { amount: '2500', currency: 'KWD' },
      gift: true,
      note: 'فقط بالعربية',
    });
  });
});

describe('lists are paginated', () => {
  it('never more than 48 items, whatever size is asked for', async () => {
    const r = await (await open(big)).data.allProducts({ page: 1, pageSize: 1000 });
    expect(LIMITS.itemsPerPage).toBe(48);
    expect(r.items).toHaveLength(48);
    expect(r).toMatchObject({ page: 1, pageSize: 48, total: 60 });
  });

  it('pages do not overlap, cover everything, and put the newest first', async () => {
    const data = (await open(big, 'en')).data;
    const first = await data.allProducts({ page: 1, pageSize: 25 });
    const second = await data.allProducts({ page: 2, pageSize: 25 });
    const third = await data.allProducts({ page: 3, pageSize: 25 });
    const all = [...first.items, ...second.items, ...third.items].map((p) => p.handle);
    expect(all).toHaveLength(60);
    expect(new Set(all).size).toBe(60);
    expect(all[0]).toBe('item-59');
    expect(all[59]).toBe('item-00');
    expect(third).toMatchObject({ page: 3, pageSize: 25, total: 60 });
    expect(third.items).toHaveLength(10);
  });

  it('a page past the end is empty with the true total', async () => {
    const r = await (await open(big)).data.allProducts({ page: 99, pageSize: 48 });
    expect(r.items).toEqual([]);
    expect(r.total).toBe(60);
  });

  it('nonsense page requests are clamped, not errors', async () => {
    const data = (await open(big)).data;
    for (const request of [
      { page: 0, pageSize: 10 },
      { page: -3, pageSize: 10 },
      { page: Number.NaN, pageSize: 10 },
      { page: 1.5, pageSize: 10 },
      { page: Number.POSITIVE_INFINITY, pageSize: 10 },
      { page: 1e300, pageSize: 10 },
    ]) {
      const r = await data.allProducts(request);
      expect(r.page, JSON.stringify(request)).toBeGreaterThanOrEqual(1);
    }
    expect((await data.allProducts({ page: 1, pageSize: 0 })).items).toHaveLength(1);
    expect((await data.allProducts({ page: 1, pageSize: -5 })).pageSize).toBe(1);
    expect((await data.allProducts({ page: 1, pageSize: Number.NaN })).pageSize).toBe(LIMITS.itemsPerPage);
  });

  it('drafts are not counted', async () => {
    expect((await (await open(big)).data.allProducts(page1)).total).toBe(60);
  });
});

describe('collections', () => {
  it('lists published collections in the merchant order, with a count of published products', async () => {
    const r = await (await open(a, 'en')).data.collections(page1);
    expect(r.total).toBe(r.items.length);
    const first = r.items.find((c) => c.handle === 'first');
    const scents = r.items.find((c) => c.handle === 'scents');
    expect(r.items.map((c) => c.handle).slice(0, 2)).toEqual(['first', 'scents']);
    expect(r.items.some((c) => c.handle === 'hidden')).toBe(false);
    expect(first).toMatchObject({ title: 'Collection first', productCount: 0, image: undefined });
    expect(scents).toMatchObject({ title: 'Collection scents', productCount: 2, fields: { season: 'Winter' } });
    expect(scents?.image).toEqual({ src: '/m/scents.jpg', alt: 'image', width: 400, height: 300 });
  });

  it("one collection by handle; a draft or another store's is undefined", async () => {
    const data = (await open(a)).data;
    expect((await data.collection('scents'))?.productCount).toBe(2);
    expect(await data.collection('hidden')).toBeUndefined();
    expect(await data.collection('beta-only')).toBeUndefined();
    expect(await data.collection('nope')).toBeUndefined();
  });

  it("its products come in the collection's order, published only, paginated", async () => {
    const data = (await open(a)).data;
    const r = await data.collectionProducts('scents', page1);
    expect(r.items.map((p) => p.handle)).toEqual(['perfume', 'oud']);
    expect(r.total).toBe(2);
    const paged = await data.collectionProducts('scents', { page: 2, pageSize: 1 });
    expect(paged.items.map((p) => p.handle)).toEqual(['oud']);
    expect(paged.total).toBe(2);
  });

  it('an unknown, draft or foreign collection has no products and no error', async () => {
    const data = (await open(a)).data;
    for (const handle of ['hidden', 'beta-only', 'nope']) {
      expect(await data.collectionProducts(handle, page1), handle).toEqual({ items: [], page: 1, pageSize: 48, total: 0 });
    }
  });
});

describe('custom content and pages', () => {
  it('entries of a type, in order, published only, fields localised and typed', async () => {
    const r = await (await open(a, 'en')).data.contentEntries('branches', page1);
    expect(r.total).toBe(2);
    expect(r.items.map((e) => e.fields['city'])).toEqual(['Hawalli', 'Kuwait City']);
    const entry = r.items[1];
    expect(entry).toMatchObject({ id: branchEntry, type: 'branches' });
    expect(entry?.fields).toEqual({
      city: 'Kuwait City',
      open: true,
      stars: 4,
      photo: { src: '/m/branch.jpg', alt: 'branch', width: 640, height: 480 },
      featured: { kind: 'product', handle: 'oud' },
      shelf: { kind: 'collection', handle: 'ref-shelf' },
    });
  });

  it("references to a draft, archived or another store's item read as absent (9.4)", async () => {
    const entry = (await (await open(a)).data.contentEntries('branches', page1)).items[1];
    for (const key of ['secret', 'gone', 'other']) expect(entry?.fields, key).not.toHaveProperty(key);
  });

  it("an unknown type, or one that is another store's, is empty", async () => {
    const data = (await open(b)).data;
    expect(await data.contentEntries('branches', page1)).toEqual({ items: [], page: 1, pageSize: 48, total: 0 });
    expect((await data.contentEntries('nope', page1)).total).toBe(0);
  });

  it('a page by handle with its template; drafts are undefined', async () => {
    const data = (await open(a, 'en')).data;
    expect(await data.page('about')).toEqual({ handle: 'about', title: 'Page about', body: 'body', template: 'page', suggested: false });
    expect((await data.page('faq'))?.template).toBe('page.faq');
    expect(await data.page('unreleased')).toBeUndefined();
    expect(await data.page('nope')).toBeUndefined();
    expect((await (await open(a, 'ar')).data.page('about'))?.title).toBe('صفحة about');
  });
});

describe('search (spec 9.3 folding)', () => {
  it('finds a product by title in either language whatever the hamza, diacritics or ta marbuta', async () => {
    const data = (await open(a)).data;
    for (const q of ['عود', 'عُود', 'أصلي', 'اصلى', 'اصلي', 'oud', 'OUD', 'genuine oud', '  oud  ']) {
      const r = await data.search(q, page1);
      expect(r.items.map((p) => p.handle), q).toContain('oud');
    }
  });

  it('finds by SKU, and never by something a draft holds', async () => {
    const data = (await open(a)).data;
    expect((await data.search('oud-l', page1)).items.map((p) => p.handle)).toEqual(['oud']);
    expect((await data.search('secret', page1)).items).toEqual([]);
    expect((await data.search('beta', page1)).items).toEqual([]);
  });

  it('an empty query or a wildcard finds nothing, a long one does not fail, and paging works', async () => {
    const data = (await open(a)).data;
    expect((await data.search('', page1)).total).toBe(0);
    expect((await data.search('   ', page1)).total).toBe(0);
    expect((await data.search('%', page1)).total).toBe(0);
    expect((await data.search('_', page1)).total).toBe(0);
    expect((await data.search('x'.repeat(5000), page1)).total).toBe(0);
    const some = await data.search('product', { page: 1, pageSize: 1 });
    expect(some.items).toHaveLength(1);
    expect(some.total).toBeGreaterThanOrEqual(1);
  });
});

describe('one read-only snapshot over one connection', () => {
  it('does not see a change committed after it began, and a new one does', async () => {
    const store = await seedStore(td, 'snap-shop');
    await seedProduct(td, store.id, { handle: 'ring', variants: [{ price: 1000 }] });
    const early = await open(store);
    expect((await early.data.product('ring'))?.priceMin.amount).toBe('1000');
    await td.admin.query(`UPDATE catalog_variants SET price_amount = 2000 WHERE store_id = $1`, [store.id]);
    await seedProduct(td, store.id, { handle: 'bracelet' });
    expect((await early.data.product('ring'))?.priceMin.amount).toBe('1000');
    expect(await early.data.product('bracelet')).toBeUndefined();
    expect((await early.data.allProducts(page1)).total).toBe(1);
    const late = await open(store);
    expect((await late.data.product('ring'))?.priceMin.amount).toBe('2000');
    expect((await late.data.allProducts(page1)).total).toBe(2);
  });

  it('the session is arabfy_render, read only, repeatable read, with the store set', async () => {
    const session = await openRenderSession({ database: td.name }, a.id);
    try {
      const r = await session.query<{ who: string; ro: string; iso: string; store: string }>(
        `SELECT current_user AS who, current_setting('transaction_read_only') AS ro,
                current_setting('transaction_isolation') AS iso, current_setting('app.store_id') AS store`,
      );
      expect(r.rows).toEqual([{ who: 'arabfy_render', ro: 'on', iso: 'repeatable read', store: a.id }]);
      await expect(session.query('SELECT 1 FROM catalog_products')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await session.close();
    }
  });

  it('uses one connection however many calls are made, and releases it on close', async () => {
    const before = await renderConnections();
    const o = await openPostgresStorefrontWith({ database: td.name }, a.id, 'ar');
    expect(await renderConnections()).toBe(before + 1);
    await Promise.all([o.data.shop(), o.data.product('oud'), o.data.collections(page1), o.data.page('about')]);
    expect(await renderConnections()).toBe(before + 1);
    const held = await td.admin.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_stat_activity WHERE usename = 'arabfy_render' AND datname = $1 AND state = 'idle in transaction' AND backend_xmin IS NOT NULL`,
      [td.name],
    );
    expect(Number(held.rows[0]?.n)).toBeGreaterThanOrEqual(1);
    await o.close();
    await connectionsSettleAt(before);
  });

  it('close is idempotent and may be called at once from several places', async () => {
    const before = await renderConnections();
    const o = await openPostgresStorefrontWith({ database: td.name }, a.id, 'ar');
    await o.data.shop();
    await Promise.all([o.close(), o.close(), o.close()]);
    await o.close();
    await connectionsSettleAt(before);
  });

  it('a call after close is refused, not run on a dead connection', async () => {
    const o = await openPostgresStorefrontWith({ database: td.name }, a.id, 'ar');
    await o.close();
    await expect(o.data.shop()).rejects.toThrow(/closed/);
    await expect(o.data.product('oud')).rejects.toThrow(/closed/);
  });

  it('a killed connection fails the next call, and close still finishes', async () => {
    const known = new Set(await renderPids());
    const o = await openPostgresStorefrontWith({ database: td.name }, a.id, 'ar');
    await o.data.shop();
    const mine = (await renderPids()).filter((pid) => !known.has(pid));
    expect(mine).toHaveLength(1);
    await td.admin.query('SELECT pg_terminate_backend($1)', [mine[0]]);
    await expect(o.data.product('oud')).rejects.toThrow();
    await expect(o.close()).resolves.toBeUndefined();
  });

  it('a store id that is not a uuid is refused before any connection is made', async () => {
    const before = await renderConnections();
    await expect(openPostgresStorefrontWith({ database: td.name }, "x'; --", 'ar')).rejects.toThrow(/store/i);
    await connectionsSettleAt(before);
  });

  it('a store without a profile fails loudly on shop() rather than inventing one', async () => {
    const bare = await td.admin.query<{ id: string }>(`INSERT INTO stores (id, subdomain) VALUES (gen_random_uuid(), 'bare-shop') RETURNING id`);
    const id = bare.rows[0]?.id ?? '';
    const o = await openPostgresStorefrontWith({ database: td.name }, id, 'ar');
    opened.push(o);
    await expect(o.data.shop()).rejects.toThrow(/profile/);
  });

  it('a database that cannot be reached is a rejection, not a hang', async () => {
    await expect(openPostgresStorefrontWith({ database: 'arabfy_does_not_exist' }, a.id, 'ar')).rejects.toThrow();
  });
});
