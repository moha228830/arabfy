// IMP: import products from a CSV with the export's columns. A dry run says what would happen and which rows are
// wrong; applying writes everything in one transaction or nothing; the plan's product limit is judged before any write.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scopesOfGroups, type Actor } from '../../src/kernel/actor.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import { toCsv } from '../../src/modules/export/domain/csv.ts';
import { COLUMNS } from '../../src/modules/export/domain/kinds.ts';
import { createExportService } from '../../src/modules/export/index.ts';
import { createPostgresExport } from '../../src/modules/export/infra/postgres-export.ts';
import { IMPORT_MAX_ROWS } from '../../src/modules/catalog/domain/csv-import.ts';
import { createCatalogRig, makeShop, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
beforeAll(async () => {
  rig = await createCatalogRig();
  await rig.stores.td.admin.query('UPDATE plans SET max_products = 6 WHERE code = $1', ['starter']);
});
afterAll(async () => {
  await rig.stores.td.drop();
});

const HEADER = 'handle,status,title_ar,title_en,variant_ar,variant_en,sku,currency,price_minor,compare_at_minor,available';
const file = (...lines: string[]): string => `${HEADER}\r\n${lines.join('\r\n')}\r\n`;

async function count(shop: Shop, table: 'catalog_products' | 'catalog_variants'): Promise<number> {
  const r = await rig.stores.td.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE store_id = $1`, [shop.storeId]);
  return Number(r.rows[0]?.n);
}

async function refusal(run: Promise<unknown>): Promise<{ kind: string; code: string }> {
  try {
    await run;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { kind: error.kind, code: error.code };
  }
  throw new Error('expected a refusal');
}

const values = (v: Record<string, string | number | null>): (string | number | null)[] => COLUMNS.products.map((key) => v[key] ?? '');

describe('a dry run', () => {
  it('counts what would be made, writes nothing, and reads Arabic with a byte order mark', async () => {
    const shop = await makeShop(rig);
    const csv = `﻿${file('shirt,active,قميص قطن,Cotton shirt,,,SH-1,SAR,4500,5500,7', ',draft,حقيبة,,,,,SAR,12000,,')}`;
    const report = await rig.catalog.importProducts(shop.owner, { csv, apply: false });
    expect(report).toEqual({ applied: false, products: 2, variants: 2, errors: [], errorCount: 0, skipped: [], skippedCount: 0 });
    expect(await count(shop, 'catalog_products')).toBe(0);
  });

  it('lists the wrong rows by their line in the file and the reason, and the good ones are still counted', async () => {
    const shop = await makeShop(rig);
    const csv = file(
      'ok,draft,جيد,Good,,,,SAR,100,,',
      'nameless,draft,,,,,,SAR,100,,',
      'badprice,draft,x,X,,,,SAR,12.5x,,',
      'noprice,active,y,Y,,,,SAR,,,',
      'badstatus,gone,z,Z,,,,SAR,100,,',
      'Bad Handle!,draft,h,H,,,,SAR,100,,',
      'cur,draft,c,C,,,,USD,100,,',
      'stock,draft,s,S,,,,SAR,100,,-3',
      'cmp,draft,k,K,,,,SAR,100,abc,',
    );
    const report = await rig.catalog.importProducts(shop.owner, { csv, apply: false });
    expect(report.products).toBe(1);
    expect(report.errors).toEqual([
      { line: 3, code: 'import.title_required' },
      { line: 4, code: 'import.price_invalid' },
      { line: 5, code: 'import.price_required' },
      { line: 6, code: 'import.status_invalid' },
      { line: 7, code: 'import.handle_invalid' },
      { line: 8, code: 'import.currency_mismatch' },
      { line: 9, code: 'import.available_invalid' },
      { line: 10, code: 'import.price_invalid' },
    ]);
    expect(report.errorCount).toBe(8);
  });

  it('finds a handle or SKU the store already has, and a SKU twice in the file', async () => {
    const shop = await makeShop(rig);
    const taken = await rig.catalog.createProduct(shop.owner, { titleEn: 'Taken', handle: 'taken' });
    const withVariant = await rig.catalog.generateVariants(shop.owner, taken.id, { priceMinor: '100' });
    await rig.catalog.updateVariant(shop.owner, taken.id, withVariant.variants[0]?.id ?? '', { sku: 'USED' });
    const csv = file('taken,draft,a,A,,,,SAR,100,,', 'fresh,draft,b,B,,,USED,SAR,100,,', 'one,draft,c,C,,,DUP,SAR,100,,', 'two,draft,d,D,,,dup,SAR,100,,');
    const report = await rig.catalog.importProducts(shop.owner, { csv, apply: false });
    // A handle the store has is not a wrong row: that product is left out and said so (the next test); a SKU is.
    expect(report.errors).toEqual([
      { line: 3, code: 'import.sku_exists' },
      { line: 5, code: 'import.sku_duplicate' },
    ]);
  });

  it('reports a file that is too long or has no usable columns as one error on line 0', async () => {
    const shop = await makeShop(rig);
    const many = `title_en,price_minor\n${Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, n) => `P${String(n)},100`).join('\n')}\n`;
    expect((await rig.catalog.importProducts(shop.owner, { csv: many, apply: false })).errors).toEqual([{ line: 0, code: 'import.too_many_rows' }]);
    expect((await rig.catalog.importProducts(shop.owner, { csv: 'sku\nA\n', apply: false })).errors).toEqual([{ line: 0, code: 'import.title_column_missing' }]);
    expect((await rig.catalog.importProducts(shop.owner, { csv: '', apply: true })).errors).toEqual([{ line: 0, code: 'import.empty' }]);
  });
});

describe('applying', () => {
  it('writes the products, their variants, options, prices and stock in one go', async () => {
    const shop = await makeShop(rig);
    const csv = file(
      'shirt,active,قميص,Shirt,صغير,Small,SH-S,SAR,4500,5500,7',
      'shirt,active,قميص,Shirt,كبير,Large,SH-L,SAR,4700,,0',
      'mug,draft,كوب,Mug,,,,SAR,2500,,',
    );
    const report = await rig.catalog.importProducts(shop.owner, { csv, apply: true });
    expect(report).toEqual({ applied: true, products: 2, variants: 3, errors: [], errorCount: 0, skipped: [], skippedCount: 0 });
    const shirt = await rig.catalog.getProduct(shop.owner, (await rig.catalog.findByHandle(shop.owner, 'shirt').then((r) => (r.kind === 'product' ? r.product.id : ''))));
    expect(shirt).toMatchObject({ status: 'active', titleAr: 'قميص', titleEn: 'Shirt' });
    expect(shirt.options).toHaveLength(1);
    expect(shirt.variants.map((v) => [v.titleEn, v.titleAr, v.priceMinor, v.compareAtMinor, v.sku, v.stock])).toEqual([
      ['Small', 'صغير', '4500', '5500', 'SH-S', 7],
      ['Large', 'كبير', '4700', null, 'SH-L', 0],
    ]);
    const mug = (await rig.catalog.listProducts(shop.owner, { status: 'draft' })).items[0];
    expect(mug?.titleAr).toBe('كوب');
    expect(await count(shop, 'catalog_products')).toBe(2);
  });

  it('takes prices in the major unit, makes a handle when there is none, and turns an unsellable active row into a draft problem', async () => {
    const shop = await makeShop(rig);
    const csv = 'title_en,title_ar,price,currency\nBlue Cap,قبعة,45.50,SAR\n';
    expect((await rig.catalog.importProducts(shop.owner, { csv, apply: true })).products).toBe(1);
    const page = await rig.catalog.listProducts(shop.owner, {});
    expect(page.items.map((p) => p.handle)).toEqual(['blue-cap']);
    const product = await rig.catalog.getProduct(shop.owner, page.items[0]?.id ?? '');
    expect(product.variants[0]?.priceMinor).toBe('4550');
  });

  it('writes nothing at all when one row is wrong', async () => {
    const shop = await makeShop(rig);
    const csv = file('good,draft,a,A,,,,SAR,100,,', 'bad,draft,,,,,,SAR,100,,');
    const report = await rig.catalog.importProducts(shop.owner, { csv, apply: true });
    expect(report.applied).toBe(false);
    expect(report.errors).toEqual([{ line: 3, code: 'import.title_required' }]);
    expect(await count(shop, 'catalog_products')).toBe(0);
  });

  it('is one transaction against the database too: a failure after some rows leaves no product behind', async () => {
    const shop = await makeShop(rig);
    // Nothing in the file is wrong, but the database refuses the second product's price: the first must go with it.
    await rig.stores.td.admin.query(`ALTER TABLE catalog_variants ADD CONSTRAINT import_probe CHECK (price_amount <> 777)`);
    try {
      await expect(rig.catalog.importProducts(shop.owner, { csv: file('one,draft,a,A,,,,SAR,100,,', 'two,draft,b,B,,,,SAR,777,,'), apply: true })).rejects.toThrow();
    } finally {
      await rig.stores.td.admin.query('ALTER TABLE catalog_variants DROP CONSTRAINT import_probe');
    }
    expect(await count(shop, 'catalog_products')).toBe(0);
  });

  it('leaves out a product whose handle the store already has, says which, and still makes the new ones (importing twice makes no copies)', async () => {
    const shop = await makeShop(rig);
    const csv = file('once,draft,a,A,,,,SAR,100,,');
    expect((await rig.catalog.importProducts(shop.owner, { csv, apply: true })).applied).toBe(true);
    const again = await rig.catalog.importProducts(shop.owner, { csv, apply: true });
    expect(again).toEqual({ applied: true, products: 0, variants: 0, errors: [], errorCount: 0, skipped: [{ line: 2, handle: 'once' }], skippedCount: 1 });
    expect(await count(shop, 'catalog_products')).toBe(1);
    // A file with an old and a new product: the dry run says so, applying makes only the new one.
    const mixed = file('once,draft,a,A,,,,SAR,100,,', 'twice,draft,b,B,,,,SAR,200,,');
    const dry = await rig.catalog.importProducts(shop.owner, { csv: mixed, apply: false });
    expect(dry).toMatchObject({ applied: false, products: 1, variants: 1, errorCount: 0, skipped: [{ line: 2, handle: 'once' }], skippedCount: 1 });
    expect(dry.errors).toEqual([]);
    expect((await rig.catalog.importProducts(shop.owner, { csv: mixed, apply: true })).applied).toBe(true);
    expect(await count(shop, 'catalog_products')).toBe(2);
  });

  it('keeps counting what it left out, even when the file also has wrong rows (nothing is written then)', async () => {
    const shop = await makeShop(rig);
    await rig.catalog.importProducts(shop.owner, { csv: file('there,draft,a,A,,,,SAR,100,,'), apply: true });
    const report = await rig.catalog.importProducts(shop.owner, { csv: file('there,draft,a,A,,,,SAR,100,,', 'bad,draft,,,,,,SAR,100,,'), apply: true });
    expect(report).toMatchObject({ applied: false, products: 0, errors: [{ line: 3, code: 'import.title_required' }], skipped: [{ line: 2, handle: 'there' }], skippedCount: 1 });
    expect(await count(shop, 'catalog_products')).toBe(1);
  });

  it('takes a draft or archived product with no price (a product the export writes with an empty price), and no variant is made for it', async () => {
    const shop = await makeShop(rig);
    const csv = file('idea,draft,فكرة,Idea,,,,SAR,,,', 'old,archived,قديم,Old,,,,SAR,,,', 'blank,,بلا حالة,No status,,,,,,,');
    const dry = await rig.catalog.importProducts(shop.owner, { csv, apply: false });
    expect(dry).toMatchObject({ applied: false, products: 3, variants: 0, errors: [], errorCount: 0 });
    expect((await rig.catalog.importProducts(shop.owner, { csv, apply: true })).applied).toBe(true);
    const idea = await rig.catalog.findByHandle(shop.owner, 'idea');
    expect(idea.kind === 'product' && [idea.product.status, idea.product.variants.length]).toEqual(['draft', 0]);
    const old = await rig.catalog.findByHandle(shop.owner, 'old');
    expect(old.kind === 'product' && [old.product.status, old.product.variants.length]).toEqual(['archived', 0]);
  });

  it('still asks for a price where one is needed: a product for sale, a row with stock, a SKU or a compare price, and every variant of a product with several', async () => {
    const shop = await makeShop(rig);
    const csv = file(
      'sale,active,a,A,,,,SAR,,,',
      'stocked,draft,b,B,,,,SAR,,,5',
      'coded,draft,c,C,,,CODE-1,SAR,,,',
      'was,draft,d,D,,,,SAR,,900,',
      'multi,draft,e,E,Red,Red,,SAR,100,,',
      'multi,draft,e,E,Blue,Blue,,SAR,,,',
    );
    const report = await rig.catalog.importProducts(shop.owner, { csv, apply: false });
    expect(report.errors).toEqual([2, 3, 4, 5, 7].map((line) => ({ line, code: 'import.price_required' })));
  });

  it('brings back its own export into an empty store and into the same store: drafts without a price come back, existing handles are left out', async () => {
    const source = await makeShop(rig);
    const seed = file(
      'shirt,active,قميص قطن,Cotton shirt,,,SH-1,SAR,4500,5500,7',
      'cap,draft,قبعة,Cap,أحمر,Red,CAP-R,SAR,3000,,2',
      'cap,draft,قبعة,Cap,أزرق,Blue,CAP-B,SAR,3200,,4',
      'shelf,archived,رف,Shelf,,,,SAR,9900,,',
    );
    expect((await rig.catalog.importProducts(source.owner, { csv: seed, apply: true })).applied).toBe(true);
    // Drafts the merchant has not priced yet: made by hand, with no variant at all.
    await rig.catalog.createProduct(source.owner, { titleAr: 'مسودة', titleEn: 'Draft idea', handle: 'draft-idea' });
    await rig.catalog.createProduct(source.owner, { titleEn: 'Second idea', handle: 'second-idea' });
    const exporter = createExportService({ repository: createPostgresExport(rig.stores.td.db) });
    for (const language of ['ar', 'en'] as const) {
      const exported = (await exporter.exportCsv(source.owner, 'products', language)).body;

      // Into an empty store: everything comes back, the priceless drafts included.
      const empty = await makeShop(rig);
      const dry = await rig.catalog.importProducts(empty.owner, { csv: exported, apply: false });
      expect(dry, language).toMatchObject({ applied: false, products: 5, variants: 4, errors: [], errorCount: 0, skippedCount: 0 });
      expect((await rig.catalog.importProducts(empty.owner, { csv: exported, apply: true })).applied, language).toBe(true);
      const shape = async (shop: Shop): Promise<unknown[]> => {
        const page = await rig.catalog.listProducts(shop.owner, {});
        const full = await Promise.all(page.items.map((p) => rig.catalog.getProduct(shop.owner, p.id)));
        return full.map((p) => [p.handle, p.status, p.titleAr, p.titleEn, p.variants.map((v) => [v.titleEn, v.sku, v.priceMinor, v.compareAtMinor, v.stock])]).toSorted((a, b) => String(a[0]).localeCompare(String(b[0])));
      };
      expect(await shape(empty), language).toEqual(await shape(source));

      // Into the store it came from: nothing is new, nothing is wrong, nothing is made.
      const before = await count(source, 'catalog_products');
      const again = await rig.catalog.importProducts(source.owner, { csv: exported, apply: false });
      expect(again, language).toMatchObject({ applied: false, products: 0, variants: 0, errors: [], errorCount: 0, skippedCount: 5 });
      expect(again.skipped.map((x) => x.handle).toSorted((a, b) => a.localeCompare(b)), language).toEqual(['cap', 'draft-idea', 'second-idea', 'shelf', 'shirt']);
      expect((await rig.catalog.importProducts(source.owner, { csv: exported, apply: true })).applied, language).toBe(true);
      expect(await count(source, 'catalog_products'), language).toBe(before);
    }
  });

  it('brings back what the export wrote: the export columns are the import columns', async () => {
    const shop = await makeShop(rig);
    const csv = toCsv(COLUMNS.products, [
      values({ handle: 'a', status: 'draft', title_ar: 'عربي', title_en: 'English', sku: 'RT-1', currency: 'SAR', price_minor: 4500, price: '45.00', compare_at_minor: 6000, compare_at: '60.00', available: 3 }),
      values({ handle: 'b', status: 'archived', title_ar: '=حقيبة', currency: 'SAR', price_minor: 100, price: '1.00' }),
    ]);
    const report = await rig.catalog.importProducts(shop.owner, { csv, apply: true });
    expect(report).toMatchObject({ applied: true, products: 2, variants: 2, errors: [] });
    const a = await rig.catalog.findByHandle(shop.owner, 'a');
    expect(a.kind === 'product' && a.product.variants.map((v) => [v.priceMinor, v.compareAtMinor, v.stock])).toEqual([['4500', '6000', 3]]);
    const b = await rig.catalog.findByHandle(shop.owner, 'b');
    expect(b.kind === 'product' && b.product.titleAr).toBe('=حقيبة');
    expect(b.kind === 'product' && b.product.status).toBe('archived');
  });
});

describe('the plan limit', () => {
  it('is judged before anything is written: the rows that do not fit are named and none is made', async () => {
    const shop = await makeShop(rig);
    for (const n of [1, 2, 3, 4]) await rig.catalog.createProduct(shop.owner, { titleEn: `P${String(n)}`, handle: `p${String(n)}` });
    const csv = file('n1,draft,a,A,,,,SAR,100,,', 'n2,draft,b,B,,,,SAR,100,,', 'n3,draft,c,C,,,,SAR,100,,');
    const report = await rig.catalog.importProducts(shop.owner, { csv, apply: true });
    expect(report).toMatchObject({ applied: false, products: 3, errors: [{ line: 4, code: 'import.over_limit' }] });
    expect(await count(shop, 'catalog_products')).toBe(4);
    const fits = await rig.catalog.importProducts(shop.owner, { csv: file('n1,draft,a,A,,,,SAR,100,,', 'n2,draft,b,B,,,,SAR,100,,'), apply: true });
    expect(fits.applied).toBe(true);
    expect(await count(shop, 'catalog_products')).toBe(6);
  });
});

describe('who may', () => {
  it('lets the catalog group in and keeps everyone else out, a dry run included', async () => {
    const shop = await makeShop(rig);
    const staff = (groups: Parameters<typeof scopesOfGroups>[0]): Actor => ({ kind: 'staff', id: randomUUID(), storeId: shop.storeId, scopes: scopesOfGroups(groups) });
    const csv = file('s,draft,a,A,,,,SAR,100,,');
    expect((await rig.catalog.importProducts(staff(['catalog']), { csv, apply: true })).applied).toBe(true);
    for (const groups of [['orders'], ['settings'], []] as const) {
      expect(await refusal(rig.catalog.importProducts(staff(groups), { csv, apply: false })), groups.join()).toMatchObject({ kind: 'forbidden' });
    }
    const job: Actor = { kind: 'ai_job', id: randomUUID(), storeId: shop.storeId, scopes: scopesOfGroups(['catalog']), onBehalfOf: shop.owner.id };
    expect(await refusal(rig.catalog.importProducts(job, { csv, apply: false }))).toMatchObject({ kind: 'forbidden' });
    expect(await refusal(rig.catalog.importProducts(undefined, { csv, apply: false }))).toEqual({ kind: 'unauthenticated', code: 'actor.missing' });
  });
});
