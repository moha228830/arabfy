// Import products from a CSV with the export's columns (spec 9.1, IMP). The same judging serves the dry run and the
// real thing: every row is read, each product's rows are grouped by handle (a row without a handle is a product of
// its own; rows that share one are the variants of one product), and the report lists the wrong rows by their line.
// Applying writes everything in ONE transaction, and only when the report has no error: one wrong row means nothing
// is written. The plan's product limit is judged here, before any write, so the rows that do not fit are named.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { parseMoney } from '../../../kernel/money/money.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import { readImportFile, type Amount, type ImportIssue, type ImportRow } from '../domain/csv-import.ts';
export { IMPORT_MAX_BYTES } from '../domain/csv-import.ts';
import { isProductStatus, type ProductStatus } from '../domain/model.ts';
import { requireHandle } from '../domain/text.ts';
import { MAX_VARIANTS, parsePriceMinor, requireSku } from '../domain/variants.ts';
import { announceProduct, asActor, productOf, type CatalogContext } from './context.ts';
import type { CatalogTransaction, Who } from './ports.ts';
import { assertSellable, freeHandle } from './products.ts';

export interface ImportInput {
  readonly csv: string;
  /** False is the dry run: the report, and nothing written. */
  readonly apply: boolean;
}

export interface ImportReport {
  readonly applied: boolean;
  /** Products the file would make: those whose rows are all right. */
  readonly products: number;
  readonly variants: number;
  /** The first 100, by line. */
  readonly errors: readonly ImportIssue[];
  readonly errorCount: number;
  /** Products the file names that the store already has (by handle): left out, not wrong. The first 100, by line. */
  readonly skipped: readonly ImportSkip[];
  readonly skippedCount: number;
}

/** A product of the file that was left out because its handle is already the store's: the line of its first row. */
export interface ImportSkip {
  readonly line: number;
  readonly handle: string;
}

const MAX_REPORTED = 100;
const MAX_TITLE = 200;
const AVAILABLE = /^\d{1,9}$/u;

interface Group {
  readonly rows: readonly ImportRow[];
  readonly status: ProductStatus;
}

function priceOf(amount: Amount | undefined, currency: CurrencyCode): bigint {
  if (amount?.minor !== undefined) return parsePriceMinor(amount.minor, currency);
  if (amount?.major !== undefined) return parseMoney(amount.major, currency).minor;
  throw new AppError('invalid', 'catalog.price_invalid');
}

/**
 * A product the export wrote without a price (a draft the merchant has not priced, which has no variant yet) comes back
 * as the same: one row, not for sale, and nothing that belongs to a variant (a stock, a SKU, a price before discount).
 */
function mayHaveNoPrice(row: ImportRow, alone: boolean): boolean {
  return alone && row.status !== 'active' && row.compareAt === undefined && row.sku === '' && row.available === '';
}

/** The first thing wrong with one row on its own, as the code the panel words; undefined when it is fine. `alone`: its product has no other row. */
function rowProblem(row: ImportRow, currency: CurrencyCode, alone: boolean): string | undefined {
  if (row.titleAr === '' && row.titleEn === '') return 'import.title_required';
  if (row.titleAr.length > MAX_TITLE || row.titleEn.length > MAX_TITLE) return 'import.text_too_long';
  if (row.status !== '' && !isProductStatus(row.status)) return 'import.status_invalid';
  if (row.handle !== '') {
    try {
      requireHandle(row.handle);
    } catch {
      return 'import.handle_invalid';
    }
  }
  if (row.currency !== '' && row.currency !== currency) return 'import.currency_mismatch';
  if (row.price === undefined) return mayHaveNoPrice(row, alone) ? undefined : 'import.price_required';
  try {
    priceOf(row.price, currency);
    if (row.compareAt !== undefined) priceOf(row.compareAt, currency);
  } catch {
    return 'import.price_invalid';
  }
  if (row.available !== '' && !AVAILABLE.test(row.available)) return 'import.available_invalid';
  if (row.sku !== '') {
    try {
      requireSku(row.sku);
    } catch {
      return 'import.sku_invalid';
    }
  }
  return undefined;
}

function statusOf(row: ImportRow | undefined): ProductStatus {
  const status = row?.status ?? '';
  return isProductStatus(status) ? status : 'draft';
}

/** Rows grouped into products, in the order of their first row. */
function grouped(rows: readonly ImportRow[]): readonly (readonly ImportRow[])[] {
  const byHandle = new Map<string, ImportRow[]>();
  const groups: ImportRow[][] = [];
  for (const row of rows) {
    const existing = row.handle === '' ? undefined : byHandle.get(row.handle);
    if (existing !== undefined) existing.push(row);
    else {
      const made = [row];
      groups.push(made);
      if (row.handle !== '') byHandle.set(row.handle, made);
    }
  }
  return groups;
}

const failed = (code: string): ImportReport => ({ applied: false, products: 0, variants: 0, errors: [{ line: 0, code }], errorCount: 1, skipped: [], skippedCount: 0 });

async function judge(tx: CatalogTransaction, rows: readonly ImportRow[], shapeIssues: readonly ImportIssue[]): Promise<{ issues: ImportIssue[]; groups: readonly Group[]; skipped: readonly ImportSkip[] }> {
  const currency = await tx.currency();
  const issues: ImportIssue[] = [...shapeIssues];
  const flagged = new Set<number>();
  const flag = (line: number, code: string): void => {
    if (flagged.has(line)) return;
    flagged.add(line);
    issues.push({ line, code });
  };
  const taken = await tx.handlesInUse(rows.flatMap((r) => (r.handle === '' ? [] : [r.handle])));
  // A product the store already has (by handle) is left out whole: its rows are not judged, and its SKUs are its own.
  const skipped: ImportSkip[] = [];
  const fresh: (readonly ImportRow[])[] = [];
  for (const members of grouped(rows)) {
    const first = members[0];
    if (first !== undefined && first.handle !== '' && taken.has(first.handle)) skipped.push({ line: first.line, handle: first.handle });
    else fresh.push(members);
  }
  const groups = fresh.map((members): Group => ({ rows: members, status: statusOf(members[0]) }));
  for (const group of groups) {
    for (const row of group.rows) {
      const problem = rowProblem(row, currency, group.rows.length === 1);
      if (problem !== undefined) flag(row.line, problem);
    }
  }
  const skusTaken = await tx.skusInUse(groups.flatMap((g) => g.rows.flatMap((r) => (r.sku === '' ? [] : [r.sku]))));
  const seenSkus = new Set<string>();

  for (const group of groups) {
    const first = group.rows[0];
    if (first === undefined) continue;
    if (group.rows.length > MAX_VARIANTS) flag(first.line, 'import.too_many_variants');
    const seenVariants = new Set<string>();
    for (const row of group.rows) {
      if (group.rows.length > 1) {
        if (row.variantAr === '' && row.variantEn === '') flag(row.line, 'import.variant_title_required');
        const key = `${row.variantAr}\u0001${row.variantEn}`;
        if (seenVariants.has(key)) flag(row.line, 'import.variant_duplicate');
        seenVariants.add(key);
      }
      if (row.sku === '') continue;
      const sku = row.sku.toLowerCase();
      if (skusTaken.has(sku)) flag(row.line, 'import.sku_exists');
      else if (seenSkus.has(sku)) flag(row.line, 'import.sku_duplicate');
      seenSkus.add(sku);
    }
  }

  // The plan's product limit, before any write: the products past the room left are named, in file order.
  const capacity = await tx.productCapacity();
  if (capacity.limit !== null) {
    let room = Math.max(capacity.limit - capacity.used, 0);
    for (const group of groups) {
      const first = group.rows[0];
      if (first === undefined || group.rows.some((r) => flagged.has(r.line))) continue;
      if (room > 0) room -= 1;
      else flag(first.line, 'import.over_limit');
    }
  }
  return { issues: issues.toSorted((a, b) => a.line - b.line), groups, skipped };
}

async function write(ctx: CatalogContext, tx: CatalogTransaction, who: Who, group: Group, at: Date): Promise<void> {
  const currency = await tx.currency();
  const [first] = group.rows;
  if (first === undefined) return;
  const id = ctx.newId();
  const handle = first.handle === '' ? await freeHandle(ctx, tx, first.titleEn) : first.handle;
  await tx.insertProduct({ id, handle, titleAr: first.titleAr, titleEn: first.titleEn, descriptionAr: '', descriptionEn: '', seoTitleAr: '', seoTitleEn: '', seoDescriptionAr: '', seoDescriptionEn: '', at });
  // A product the export wrote with no price has no variant yet: it comes back as a draft with none.
  if (first.price === undefined) {
    if (group.status !== 'draft') await tx.updateProduct(id, { status: group.status }, at);
    await announceProduct(tx, await productOf(tx, id), 'created', []);
    return;
  }
  const several = group.rows.length > 1;
  const valueIds = group.rows.map(() => ctx.newId());
  if (several) {
    await tx.replaceOptions(id, [{ nameAr: 'الخيار', nameEn: 'Option', valuesAr: group.rows.map((r) => r.variantAr), valuesEn: group.rows.map((r) => r.variantEn), valueIds }], at);
  }
  const variants = group.rows.map((row, position) => ({
    id: ctx.newId(),
    position,
    titleAr: several ? row.variantAr : '',
    titleEn: several ? row.variantEn : '',
    optionValuesAr: several ? [row.variantAr] : [],
    optionValuesEn: several ? [row.variantEn] : [],
    optionValueIds: several ? [valueIds[position] ?? ''] : [],
    priceMinor: priceOf(row.price, currency),
    compareAtMinor: row.compareAt === undefined ? null : priceOf(row.compareAt, currency),
  }));
  await tx.insertVariants(id, variants);
  for (const [index, v] of variants.entries()) {
    const row = group.rows[index];
    if (row === undefined) continue;
    if (row.sku !== '') await tx.updateVariant(v.id, { sku: requireSku(row.sku) });
    if (row.available !== '') await tx.setStock({ variantId: v.id, locationId: undefined, available: Number(row.available), lowThreshold: undefined, who, at });
  }
  if (group.status !== 'draft') {
    if (group.status === 'active') assertSellable(await productOf(tx, id));
    await tx.updateProduct(id, { status: group.status }, at);
  }
  await announceProduct(tx, await productOf(tx, id), 'created', variants.map((v) => v.id));
}

export async function importProducts(ctx: CatalogContext, actor: Actor | undefined, input: ImportInput): Promise<ImportReport> {
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx, who) => {
    const file = readImportFile(input.csv);
    if (file.fileError !== undefined) return failed(file.fileError);
    const { issues, groups, skipped } = await judge(tx, file.rows, file.issues);
    // A product counts when its own rows are right; the room the plan leaves is judged apart (over_limit).
    const wrong = new Set(issues.filter((i) => i.code !== 'import.over_limit').map((i) => i.line));
    const clean = groups.filter((g) => g.rows.every((r) => !wrong.has(r.line)));
    const report = {
      products: clean.length,
      variants: clean.reduce((n, g) => n + g.rows.filter((r) => r.price !== undefined).length, 0),
      errors: issues.slice(0, MAX_REPORTED),
      errorCount: issues.length,
      skipped: skipped.slice(0, MAX_REPORTED),
      skippedCount: skipped.length,
    };
    if (!input.apply || issues.length > 0) return { applied: false, ...report };
    for (const group of groups) await write(ctx, tx, who, group, at);
    return { applied: true, ...report };
  });
}
