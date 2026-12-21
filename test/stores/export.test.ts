// EXP-1: the export file holds this store's data only and opens in Excel in Arabic (UTF-8 with a byte
// order mark). EXP-2: a cell that starts with = + - or @ is written as text, with an apostrophe in front,
// so a shopper's name can never run as a formula on the merchant's computer.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import { createExportService, type ExportService } from '../../src/modules/export/index.ts';
import { createPostgresExport } from '../../src/modules/export/infra/postgres-export.ts';
import { cellText, toCsv } from '../../src/modules/export/domain/csv.ts';
import { actorWith, closeRig, createOrdersRig, freshPhone, makeShop, makeVariant, place, type OrdersRig } from '../orders/kit.ts';

let rig: OrdersRig;
let exports: ExportService;

beforeAll(async () => {
  rig = await createOrdersRig();
  exports = createExportService({ repository: createPostgresExport(rig.catalog.stores.td.db) });
});
afterAll(async () => {
  await closeRig(rig);
});

/** A small CSV reader (RFC 4180): the rows of cells, quotes undone. */
function parse(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < csv.length; i += 1) {
    const c = csv[i] ?? '';
    if (quoted) {
      if (c === '"' && csv[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\r' && csv[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) rows.push([...row, cell]);
  return rows;
}

describe('EXP-1: what the file holds', () => {
  it('has this store alone, in all three files, and opens in Excel in Arabic', async () => {
    const mine = await makeShop(rig.catalog);
    const theirs = await makeShop(rig.catalog);
    const myProduct = await rig.catalog.catalog.createProduct(mine.owner, { titleAr: 'قميص قطني', titleEn: 'Cotton shirt', handle: 'cotton-shirt' });
    await rig.catalog.catalog.createProduct(theirs.owner, { titleAr: 'حذاء جلد', titleEn: 'Leather shoe', handle: 'leather-shoe' });
    const myVariant = await makeVariant(rig, { shop: mine });
    const theirVariant = await makeVariant(rig, { shop: theirs });
    const myPhone = freshPhone();
    const theirPhone = freshPhone();
    await place(rig, { variantId: myVariant, storeId: mine.storeId, phone: myPhone, name: 'نورة العتيبي' });
    await place(rig, { variantId: theirVariant, storeId: theirs.storeId, phone: theirPhone, name: 'Other Shopper' });

    const products = await exports.exportCsv(mine.owner, 'products');
    const orders = await exports.exportCsv(mine.owner, 'orders');
    const shoppers = await exports.exportCsv(mine.owner, 'shoppers');

    for (const file of [products, orders, shoppers]) {
      expect(file.body.startsWith('﻿')).toBe(true);
      expect(file.filename).toMatch(/\.csv$/u);
      expect(Buffer.from(file.body, 'utf8').subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    }
    expect(products.body).toContain('قميص قطني');
    expect(products.body).toContain(myProduct.handle);
    expect(products.body).not.toContain('حذاء');
    expect(products.body).not.toContain('leather');
    expect(orders.body).toContain('نورة العتيبي');
    expect(orders.body).not.toContain('Other Shopper');
    expect(shoppers.body).toContain('نورة العتيبي');
    expect(shoppers.body).not.toContain('Other Shopper');
    expect(shoppers.body).not.toContain(theirPhone.slice(1));

    // The header row is in Arabic by default, and every row has as many cells as the header.
    const table = parse(products.body.slice(1));
    expect(table[0]?.join('')).toMatch(/[؀-ۿ]/u);
    for (const row of table) expect(row).toHaveLength(table[0]?.length ?? -1);
    const english = await exports.exportCsv(mine.owner, 'products', 'en');
    expect(parse(english.body.slice(1))[0]).toContain('handle');
  });

  it('one row for each shopper however many orders, with the count', async () => {
    const shop = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop });
    const phone = freshPhone();
    await place(rig, { variantId, storeId: shop.storeId, phone, name: 'Sara' });
    await place(rig, { variantId, storeId: shop.storeId, phone, name: 'Sara' });
    const table = parse((await exports.exportCsv(shop.owner, 'shoppers', 'en')).body.slice(1));
    expect(table).toHaveLength(2);
    const header = table[0] ?? [];
    expect(table[1]?.[header.indexOf('orders')]).toBe('2');
  });

  it('answers a staff member without the right to read it with a refusal, and writes nothing', async () => {
    const shop = await makeShop(rig.catalog);
    const staff = actorWith(shop, ['read_products']);
    expect((await exports.exportCsv(staff, 'products')).body).toContain('﻿');
    for (const kind of ['orders', 'shoppers'] as const) {
      try {
        await exports.exportCsv(staff, kind);
        expect.unreachable();
      } catch (error) {
        expect(isAppError(error) && error.kind).toBe('forbidden');
      }
    }
  });
});

describe('EXP-1: money is written as an ordinary amount with its currency beside it', () => {
  it('writes 45.00, not 4500, in the three files, and names no minor unit in any header', async () => {
    const shop = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop });
    await rig.admin.query('UPDATE catalog_variants SET price_amount = 4500, compare_at_amount = 6000 WHERE id = $1', [variantId]);
    await place(rig, { variantId, storeId: shop.storeId, phone: freshPhone(), name: 'Nora' });

    for (const language of ['en', 'ar'] as const) {
      for (const kind of ['products', 'orders', 'shoppers'] as const) {
        const header = parse((await exports.exportCsv(shop.owner, kind, language)).body.slice(1))[0] ?? [];
        expect(header.join('|')).not.toMatch(/minor|بأصغر وحدة/u);
        expect(header).toContain(language === 'en' ? 'currency' : 'العملة');
      }
    }
    const products = parse((await exports.exportCsv(shop.owner, 'products', 'en')).body.slice(1));
    const pHead = products[0] ?? [];
    expect(products[1]?.[pHead.indexOf('price')]).toBe('45.00');
    expect(products[1]?.[pHead.indexOf('compare_at')]).toBe('60.00');
    expect(products[1]?.[pHead.indexOf('currency')]).toBe('SAR');

    const orders = parse((await exports.exportCsv(shop.owner, 'orders', 'en')).body.slice(1));
    const oHead = orders[0] ?? [];
    const row = orders[1] ?? [];
    for (const column of ['subtotal', 'discount', 'delivery', 'cod_fee', 'total']) expect(row[oHead.indexOf(column)], column).toMatch(/^\d+\.\d{2}$/u);
    expect(row[oHead.indexOf('subtotal')]).toBe('45.00');
    expect(row[oHead.indexOf('currency')]).toBe('SAR');

    const shoppers = parse((await exports.exportCsv(shop.owner, 'shoppers', 'en')).body.slice(1));
    expect(shoppers[1]?.[(shoppers[0] ?? []).indexOf('total')]).toMatch(/^\d+\.\d{2}$/u);
  });

  it('uses the currency\'s own digits: a dinar has three', async () => {
    const shop = await makeShop(rig.catalog);
    await rig.admin.query("UPDATE store_profile SET currency = 'KWD' WHERE store_id = $1", [shop.storeId]);
    await rig.admin.query("UPDATE stores SET currency = 'KWD' WHERE id = $1", [shop.storeId]);
    const product = await rig.catalog.catalog.createProduct(shop.owner, { titleEn: 'Oud', handle: 'oud-kwd' });
    await rig.catalog.catalog.generateVariants(shop.owner, product.id, { priceMinor: '12500' });
    const products = parse((await exports.exportCsv(shop.owner, 'products', 'en')).body.slice(1));
    const head = products[0] ?? [];
    expect(products[1]?.[head.indexOf('price')]).toBe('12.500');
    expect(products[1]?.[head.indexOf('currency')]).toBe('KWD');
  });
});

describe('EXP-2: a formula is text', () => {
  it.each(['=1+1', '+966500000000', '-5', '@SUM(A1)', '=HYPERLINK(A1)'])('writes %s with an apostrophe in front', (value) => {
    expect(cellText(value)).toBe(`'${value}`);
  });

  it('leaves ordinary text and numbers alone, and quotes what needs it', () => {
    expect(cellText('قميص')).toBe('قميص');
    expect(cellText('a,b')).toBe('"a,b"');
    expect(cellText('say "hi"\nnow')).toBe('"say ""hi""\nnow"');
    expect(cellText(-5)).toBe('-5');
    expect(cellText(null)).toBe('');
    expect(toCsv(['a'], [['x']])).toBe('﻿a\r\nx\r\n');
  });

  it('in the files a shopper made: the name, the e-mail and the product title come out as text', async () => {
    const shop = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop });
    await rig.catalog.catalog.createProduct(shop.owner, { titleEn: '=cmd|calc', handle: 'formula-title' });
    for (const [i, name] of ['=1+1', '+1+1', '-1+1', '@SUM(1)'].entries()) await place(rig, { variantId, storeId: shop.storeId, name, phone: freshPhone(), ip: `10.9.9.${String(i + 1)}` });

    const shoppers = parse((await exports.exportCsv(shop.owner, 'shoppers', 'en')).body.slice(1));
    const names = shoppers.slice(1).map((r) => r[(shoppers[0] ?? []).indexOf('name')]);
    expect(names.toSorted((a, b) => String(a).localeCompare(String(b)))).toEqual(["'+1+1", "'-1+1", "'=1+1", "'@SUM(1)"].toSorted((a, b) => a.localeCompare(b)));
    for (const row of parse((await exports.exportCsv(shop.owner, 'orders', 'en')).body.slice(1)).slice(1)) {
      expect(row.some((cell) => /^[=@]/u.test(cell))).toBe(false);
    }
    const products = (await exports.exportCsv(shop.owner, 'products', 'en')).body;
    expect(products).toContain("'=cmd|calc");
    expect(products).not.toMatch(/,=cmd/u);
  });
});
