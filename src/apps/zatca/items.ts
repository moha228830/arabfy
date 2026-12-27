// The lines of a ZATCA document, worked out of part A's frozen figures (spec 18.9, ZTC-4). Nothing here recomputes a total: a line's
// tax is the frozen tax, its extension is the frozen taxable amount less the tax inside it, and the sums are checked against the frozen
// totals before a document is made (a mismatch is a bug, and stops the document rather than sending a wrong one).
//
// A credit note's lines carry what was paid back (tax included, whatever the store's price mode), so its tax is spread over the taxable
// lines in proportion to their amounts: the parts add up to the note's frozen tax exactly.
import type { DocumentToSign } from '../../modules/einvoice/index.ts';
import { rateHundredths, spread, taxOn, type InvoiceLineView, type InvoiceView } from '../../modules/tax/index.ts';

export type Category = 'S' | 'E' | 'O';

export interface Item {
  readonly name: string;
  /** Units, as the decimal text the XML carries. */
  readonly quantity: string;
  readonly unitsInt: bigint;
  /** Before the discount, without tax. */
  readonly grossMinor: bigint;
  readonly discountMinor: bigint;
  /** The line extension: after the discount, without tax. */
  readonly extMinor: bigint;
  readonly taxMinor: bigint;
  readonly category: Category;
  /** The rate in hundredths of a percent (0 for a line that carries none). */
  readonly rateHundredths: bigint;
}

const OUT_OF_SCOPE_REASON = 'VATEX-SA-OOS';

export const OUT_OF_SCOPE = { code: OUT_OF_SCOPE_REASON, text: 'Not subject to VAT' } as const;

function nameOf(line: { readonly titleAr: string; readonly titleEn: string; readonly variantTitleAr: string; readonly variantTitleEn: string }): string {
  const title = line.titleAr !== '' ? line.titleAr : line.titleEn;
  const variant = line.titleAr !== '' ? line.variantTitleAr : line.variantTitleEn;
  return variant === '' ? title : `${title} - ${variant}`;
}

function invoiceItem(line: InvoiceLineView, inclusive: boolean): Item {
  const tax = BigInt(line.taxMinor);
  const taxable = BigInt(line.taxableMinor);
  const share = BigInt(line.discountShareMinor);
  const r = line.exempt ? 0n : rateHundredths(line.rate);
  const ext = inclusive ? taxable - tax : taxable;
  const discount = inclusive && r > 0n ? share - taxOn(share, r, true) : share;
  return { name: nameOf(line), quantity: String(line.quantity), unitsInt: BigInt(line.quantity), grossMinor: ext + discount, discountMinor: discount, extMinor: ext, taxMinor: tax, category: line.exempt ? 'E' : 'S', rateHundredths: r };
}

function chargeItem(name: string, amount: bigint, tax: bigint, inclusive: boolean, r: bigint): Item | undefined {
  if (amount <= 0n) return undefined;
  const ext = inclusive ? amount - tax : amount;
  return { name, quantity: '1', unitsInt: 1n, grossMinor: ext, discountMinor: 0n, extMinor: ext, taxMinor: tax, category: tax > 0n ? 'S' : 'O', rateHundredths: tax > 0n ? r : 0n };
}

/** The lines of an invoice, delivery and cash fee included (each is a line of its own, as the invoice prints them). */
export function invoiceItems(invoice: InvoiceView): readonly Item[] {
  const r = rateHundredths(invoice.rate);
  const lines = invoice.lines.map((l) => invoiceItem(l, invoice.inclusive));
  const delivery = chargeItem('Delivery - توصيل', BigInt(invoice.deliveryMinor), BigInt(invoice.deliveryTaxMinor), invoice.inclusive, r);
  const cod = chargeItem('Cash on delivery fee - رسم الدفع عند الاستلام', BigInt(invoice.codFeeMinor), BigInt(invoice.codFeeTaxMinor), invoice.inclusive, r);
  const items = [...lines, ...(delivery === undefined ? [] : [delivery]), ...(cod === undefined ? [] : [cod])];
  const ext = items.reduce((sum, i) => sum + i.extMinor, 0n);
  const tax = items.reduce((sum, i) => sum + i.taxMinor, 0n);
  if (tax !== BigInt(invoice.taxMinor) || ext + tax !== BigInt(invoice.totalMinor)) throw new Error('the invoice lines do not add up to the invoice');
  return items;
}

/** The lines of a credit (or debit) note: what each refunded line gave back, the delivery refunded, and any rest the note closed. */
export function noteItems(doc: DocumentToSign): readonly Item[] {
  const note = doc.note;
  if (note === undefined) throw new Error('a note needs its note');
  const invoice = doc.invoice;
  const r = rateHundredths(invoice.rate);
  const parts: { readonly name: string; readonly gross: bigint; readonly quantity: bigint; readonly taxable: boolean; readonly category: Category; readonly rate: bigint }[] = [];
  for (const line of note.lines) {
    const match = invoice.lines.find((l) => l.titleAr === line.titleAr && l.variantTitleAr === line.variantTitleAr && l.titleEn === line.titleEn);
    const exempt = match?.exempt === true;
    parts.push({ name: nameOf(line), gross: BigInt(line.amountMinor), quantity: BigInt(Math.max(line.quantity, 1)), taxable: !exempt, category: exempt ? 'E' : 'S', rate: exempt ? 0n : r });
  }
  const shipping = BigInt(note.shippingMinor);
  if (shipping > 0n) {
    const taxed = BigInt(invoice.deliveryTaxMinor) > 0n;
    parts.push({ name: 'Delivery - توصيل', gross: shipping, quantity: 1n, taxable: taxed, category: taxed ? 'S' : 'O', rate: taxed ? r : 0n });
  }
  const rest = BigInt(note.totalMinor) - parts.reduce((sum, p) => sum + p.gross, 0n);
  if (rest > 0n) {
    const anyTaxed = invoice.lines.some((l) => !l.exempt) || BigInt(invoice.deliveryTaxMinor) > 0n;
    parts.push({ name: `Refund against ${invoice.number} - استرداد عن ${invoice.number}`, gross: rest, quantity: 1n, taxable: anyTaxed, category: anyTaxed ? 'S' : 'E', rate: anyTaxed ? r : 0n });
  }
  if (rest < 0n) throw new Error('the note lines are more than the note');
  const taxed = parts.filter((p) => p.taxable);
  const shares = taxed.length === 0 ? [] : spread(BigInt(note.taxMinor), taxed.map((p) => p.gross));
  let at = 0;
  const items = parts.map((p): Item => {
    const tax = p.taxable ? (shares[at++] ?? 0n) : 0n;
    const ext = p.gross - tax;
    return { name: p.name, quantity: String(p.quantity), unitsInt: p.quantity, grossMinor: ext, discountMinor: 0n, extMinor: ext, taxMinor: tax, category: p.category, rateHundredths: p.rate };
  });
  const tax = items.reduce((sum, i) => sum + i.taxMinor, 0n);
  if (tax !== BigInt(note.taxMinor)) throw new Error('the note lines do not carry the note tax');
  return items;
}

export function itemsOf(doc: DocumentToSign): readonly Item[] {
  return doc.kind === 'invoice' ? invoiceItems(doc.invoice) : noteItems(doc);
}
