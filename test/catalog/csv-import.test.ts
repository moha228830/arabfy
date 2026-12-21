// IMP: the file a merchant imports products from. Excel in Arabic writes a byte order mark, CRLF, sometimes a
// semicolon; the export's own columns (English keys or Arabic headers) are the file's columns; a cell the export
// protected from formulas gets its apostrophe back off.
import { describe, expect, it } from 'vitest';
import { COLUMNS, headersOf } from '../../src/modules/export/domain/kinds.ts';
import { toCsv } from '../../src/modules/export/domain/csv.ts';
import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS, readImportFile, splitCsv } from '../../src/modules/catalog/domain/csv-import.ts';

describe('splitCsv', () => {
  it('drops the byte order mark, reads CRLF and LF, quotes with commas, quotes and line breaks', () => {
    const text = '﻿a,b\r\n1,"x, y"\r\n"he said ""hi""","two\nlines"\n';
    expect(splitCsv(text)).toEqual([['a', 'b'], ['1', 'x, y'], ['he said "hi"', 'two\nlines']]);
  });

  it('detects a semicolon file and keeps Arabic text whole', () => {
    expect(splitCsv('العنوان;السعر\nقميص قطن;45.00\n')).toEqual([['العنوان', 'السعر'], ['قميص قطن', '45.00']]);
  });

  it('skips blank lines and keeps an empty last cell', () => {
    expect(splitCsv('a,b\n\n1,\n')).toEqual([['a', 'b'], ['1', '']]);
  });

  it('refuses a quote that never closes by reading to the end as one cell, not by hanging', () => {
    expect(splitCsv('a,b\n1,"open\n2,3')).toEqual([['a', 'b'], ['1', 'open\n2,3']]);
  });
});

/** One export row of product 4500 minor (45.00) by column key, whichever way the export writes its prices. */
const VALUES: Record<string, string | number | null> = { handle: 'shirt', status: 'active', title_ar: 'قميص', title_en: 'Shirt', sku: 'S1', currency: 'SAR', price_minor: 4500, price: '45.00', compare_at_minor: null, compare_at: null, available: 3, created_at: '2030-01-01T00:00:00.000Z' };
const exportRow = (): (string | number | null)[] => COLUMNS.products.map((key) => VALUES[key] ?? '');
const PRICE = COLUMNS.products.includes('price_minor') ? { minor: '4500' } : { major: '45.00' };

describe('readImportFile', () => {
  const header = 'handle,status,title_ar,title_en,variant_ar,variant_en,sku,currency,price_minor,compare_at_minor,available';

  it('reads the export columns into typed rows with the file line of each', () => {
    const file = readImportFile(`﻿${header}\r\nshirt,active,قميص,Shirt,,,SH-1,SAR,4500,5500,7\r\n`);
    expect(file.fileError).toBeUndefined();
    expect(file.rows).toEqual([
      { line: 2, handle: 'shirt', status: 'active', titleAr: 'قميص', titleEn: 'Shirt', variantAr: '', variantEn: '', sku: 'SH-1', currency: 'SAR', price: { minor: '4500' }, compareAt: { minor: '5500' }, available: '7' },
    ]);
  });

  it('takes the Arabic headers of the export, and a price written in the major unit', () => {
    const file = readImportFile(`${headersOf('products', 'ar').join(',')}\n${exportRow().join(',')}\n`);
    expect(file.fileError).toBeUndefined();
    expect(file.rows[0]).toMatchObject({ handle: 'shirt', titleAr: 'قميص', available: '3', price: PRICE });
    const major = readImportFile('title_en,price,compare_at,currency\nShirt,45.50,60,SAR\n');
    expect(major.rows[0]).toMatchObject({ titleEn: 'Shirt', price: { major: '45.50' }, compareAt: { major: '60' }, currency: 'SAR' });
  });

  it('keeps the digits of a three-decimal currency as the export wrote them', () => {
    const file = readImportFile('handle,title_en,currency,price,compare_at\nk,Kuwaiti,KWD,12.500,15.250\n');
    expect(file.rows[0]).toMatchObject({ currency: 'KWD', price: { major: '12.500' }, compareAt: { major: '15.250' } });
  });

  it('accepts every column key the export writes for products (the two files are one contract)', () => {
    const file = readImportFile(toCsv(COLUMNS.products, [exportRow()]));
    expect(file.fileError).toBeUndefined();
    expect(file.rows[0]).toMatchObject({ handle: 'shirt', status: 'active', titleAr: 'قميص', sku: 'S1', price: PRICE, available: '3' });
  });

  it('takes the apostrophe the export put before a formula-looking text off again', () => {
    const file = readImportFile(`${header}\nh,draft,'=SUM(1),'-dash,,,,SAR,100,,\n`);
    expect(file.rows[0]).toMatchObject({ titleAr: '=SUM(1)', titleEn: '-dash' });
  });

  it('says what is wrong with the file as a whole: empty, no title column, no price column, too big, too many rows', () => {
    expect(readImportFile('').fileError).toBe('import.empty');
    expect(readImportFile('handle,price_minor\nh,100\n').fileError).toBe('import.title_column_missing');
    expect(readImportFile('title_en,sku\nA,1\n').fileError).toBe('import.price_column_missing');
    expect(readImportFile('x'.repeat(IMPORT_MAX_BYTES + 1)).fileError).toBe('import.too_big');
    const rows = Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, n) => `P${String(n)},100`).join('\n');
    expect(readImportFile(`title_en,price_minor\n${rows}\n`).fileError).toBe('import.too_many_rows');
  });

  it('flags a row with more cells than the header, and ignores a column it does not know', () => {
    const file = readImportFile('title_en,price_minor,colour\nA,100,red\nB,200,blue,extra\n');
    expect(file.rows.map((r) => r.titleEn)).toEqual(['A']);
    expect(file.issues).toEqual([{ line: 3, code: 'import.row_shape' }]);
  });
});
