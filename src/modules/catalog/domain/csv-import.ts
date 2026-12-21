// The file a merchant imports products from (spec 9.1, IMP): the export's own columns. Excel in Arabic writes a byte
// order mark, CRLF and sometimes a semicolon; a cell the export protected from formulas has an apostrophe in front,
// which is taken off again. This file only reads text into typed cells; judging them is the use case's.
import { westernDigits } from './pricing.ts';

/** Characters of the whole file (the request body of the route is limited to match). */
export const IMPORT_MAX_BYTES = 400_000;
export const IMPORT_MAX_ROWS = 2000;

const BOM = '﻿';

function delimiterOf(text: string): string {
  const firstLine = text.split(/\r?\n/u, 1)[0] ?? '';
  const counts = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length - 1] as const);
  const best = counts.reduce((a, b) => (b[1] > a[1] ? b : a));
  return best[1] === 0 ? ',' : best[0];
}

/** Rows of cells. A quote that never closes runs to the end of the text as one cell; blank lines are skipped. */
export function splitCsv(raw: string): string[][] {
  const text = raw.startsWith(BOM) ? raw.slice(1) : raw;
  const delimiter = delimiterOf(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endCell = (): void => {
    row.push(cell);
    cell = '';
  };
  const endRow = (): void => {
    endCell();
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (quoted) {
      if (char === '"') {
        if (text.charAt(i + 1) === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) endCell();
    else if (char === '\n') endRow();
    else if (char === '\r') {
      if (text.charAt(i + 1) !== '\n') endRow();
    } else cell += char;
  }
  if (cell !== '' || row.length > 0) endRow();
  return rows;
}

export interface Amount {
  readonly minor?: string;
  readonly major?: string;
}

export interface ImportRow {
  /** The line of the file, counting the header as line 1. */
  readonly line: number;
  readonly handle: string;
  readonly status: string;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantAr: string;
  readonly variantEn: string;
  readonly sku: string;
  readonly currency: string;
  readonly price: Amount | undefined;
  readonly compareAt: Amount | undefined;
  readonly available: string;
}

export interface ImportIssue {
  /** 0 for the file as a whole. */
  readonly line: number;
  readonly code: string;
}

export interface ImportFile {
  readonly rows: readonly ImportRow[];
  readonly issues: readonly ImportIssue[];
  /** Set when the file as a whole cannot be read. */
  readonly fileError?: string;
}

type Field = 'handle' | 'status' | 'titleAr' | 'titleEn' | 'variantAr' | 'variantEn' | 'sku' | 'currency' | 'priceMinor' | 'price' | 'compareAtMinor' | 'compareAt' | 'available';

// The export's English keys and its Arabic headers (kinds.ts); a price may also be written in the major unit.
const ALIASES: Readonly<Record<string, Field>> = {
  handle: 'handle',
  'المعرف': 'handle',
  status: 'status',
  'الحالة': 'status',
  title_ar: 'titleAr',
  'العنوان بالعربية': 'titleAr',
  title_en: 'titleEn',
  'العنوان بالإنجليزية': 'titleEn',
  variant_ar: 'variantAr',
  'الخيار بالعربية': 'variantAr',
  variant_en: 'variantEn',
  'الخيار بالإنجليزية': 'variantEn',
  sku: 'sku',
  'رمز المنتج': 'sku',
  currency: 'currency',
  'العملة': 'currency',
  price_minor: 'priceMinor',
  'السعر (بأصغر وحدة)': 'priceMinor',
  price: 'price',
  'السعر': 'price',
  compare_at_minor: 'compareAtMinor',
  'السعر قبل الخصم (بأصغر وحدة)': 'compareAtMinor',
  compare_at: 'compareAt',
  'السعر قبل الخصم': 'compareAt',
  available: 'available',
  'المتوفر': 'available',
};

/** A header cell in its one spelling: lower case, without Arabic vowel marks and without the tatweel. */
function headerKey(cell: string): string {
  return cell.trim().toLowerCase().replaceAll(/[ً-ْٰـ]/gu, '');
}

const FORMULA_GUARD = /^'(?=[=+\-@\t\r])/u;

function amountOf(minor: string | undefined, major: string | undefined): Amount | undefined {
  if (minor !== undefined && minor.trim() !== '') return { minor: westernDigits(minor) };
  if (major !== undefined && major.trim() !== '') return { major: westernDigits(major) };
  return undefined;
}

export function readImportFile(text: string): ImportFile {
  if (text.length > IMPORT_MAX_BYTES) return { rows: [], issues: [], fileError: 'import.too_big' };
  const table = splitCsv(text);
  const head = table[0];
  if (head === undefined || table.length < 2) return { rows: [], issues: [], fileError: 'import.empty' };
  const columns = new Map<Field, number>();
  head.forEach((cell, index) => {
    const field = ALIASES[headerKey(cell)];
    if (field !== undefined && !columns.has(field)) columns.set(field, index);
  });
  if (!columns.has('titleAr') && !columns.has('titleEn')) return { rows: [], issues: [], fileError: 'import.title_column_missing' };
  if (!columns.has('priceMinor') && !columns.has('price')) return { rows: [], issues: [], fileError: 'import.price_column_missing' };
  if (table.length - 1 > IMPORT_MAX_ROWS) return { rows: [], issues: [], fileError: 'import.too_many_rows' };

  const rows: ImportRow[] = [];
  const issues: ImportIssue[] = [];
  table.slice(1).forEach((cells, offset) => {
    const line = offset + 2;
    if (cells.length > head.length) {
      issues.push({ line, code: 'import.row_shape' });
      return;
    }
    const cell = (field: Field): string => {
      const index = columns.get(field);
      return index === undefined ? '' : (cells[index] ?? '').replace(FORMULA_GUARD, '').trim();
    };
    const price = amountOf(cell('priceMinor'), cell('price'));
    const compareAt = amountOf(cell('compareAtMinor'), cell('compareAt'));
    rows.push({
      line,
      handle: cell('handle'),
      status: cell('status').toLowerCase(),
      titleAr: cell('titleAr'),
      titleEn: cell('titleEn'),
      variantAr: cell('variantAr'),
      variantEn: cell('variantEn'),
      sku: cell('sku'),
      currency: cell('currency').toUpperCase(),
      price,
      compareAt,
      available: westernDigits(cell('available')),
    });
  });
  return { rows, issues };
}
