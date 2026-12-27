// The sample documents of the compliance check (spec 18.9, ZTC-7): one of each kind the store will issue (a simplified invoice, a credit
// note, a debit note), made of invented figures and the store's own seller. They carry the awkward things a real invoice does: a discount,
// an exempt line, delivery and a cash-on-delivery fee. Nothing here belongs to a real customer or order.
import type { CreditNoteView, InvoiceView } from '../../modules/tax/index.ts';
import type { DocumentToSign, UnitIdentity } from '../../modules/einvoice/index.ts';

const line = (title: string, titleAr: string, quantity: number, unit: bigint, share: bigint, exempt: boolean, inclusive: boolean) => {
  const total = unit * BigInt(quantity);
  const taxable = total - share;
  const tax = exempt ? 0n : inclusive ? (taxable * 15n * 2n + 115n) / (2n * 115n) : (taxable * 15n * 2n + 100n) / (2n * 100n);
  return { titleAr, titleEn: title, variantTitleAr: '', variantTitleEn: '', sku: null, quantity, unitPriceMinor: unit.toString(), lineTotalMinor: total.toString(), discountShareMinor: share.toString(), taxableMinor: taxable.toString(), taxMinor: tax.toString(), rate: exempt ? '0' : '15', exempt };
};

/** The sample invoice, in the store's price mode: prices that hold the tax or not. */
export function sampleInvoice(seller: { readonly taxNumber: string; readonly nameAr: string; readonly nameEn: string }, now: Date, inclusive: boolean): InvoiceView {
  const lines = [line('Sample item', 'صنف تجريبي', 2, 11500n, 500n, false, inclusive), line('Sample exempt item', 'صنف معفى تجريبي', 1, 5000n, 0n, true, inclusive)];
  const deliveryTax = inclusive ? 261n : 300n;
  const codTax = inclusive ? 130n : 150n;
  const sumTax = lines.reduce((s, l) => s + BigInt(l.taxMinor), 0n) + deliveryTax + codTax;
  const subtotal = lines.reduce((s, l) => s + BigInt(l.lineTotalMinor), 0n);
  const delivery = 2000n;
  const cod = 1000n;
  const added = inclusive ? 0n : sumTax;
  return {
    id: 'sample', number: 'INV-SAMPLE', orderId: 'sample', orderNumber: 1, issuedAt: now, currency: 'SAR', paymentMethod: 'cod', country: 'SA', taxNumber: seller.taxNumber,
    seller: { nameAr: seller.nameAr, nameEn: seller.nameEn, addressAr: '', addressEn: '' }, buyer: { name: 'عميل تجريبي', phone: '', address: '' }, rate: '15', inclusive, lines,
    subtotalMinor: subtotal.toString(), discountMinor: '500', deliveryMinor: delivery.toString(), deliveryTaxMinor: deliveryTax.toString(), codFeeMinor: cod.toString(), codFeeTaxMinor: codTax.toString(),
    taxMinor: sumTax.toString(), taxAddedMinor: added.toString(), totalMinor: (subtotal - 500n + delivery + cod + added).toString(), qr: null,
  };
}

export function sampleNote(invoice: InvoiceView, now: Date): CreditNoteView {
  const first = invoice.lines[0];
  const total = 11500n;
  return {
    id: 'sample', number: 'CN-SAMPLE', invoiceId: invoice.id, invoiceNumber: invoice.number, orderId: invoice.orderId, kind: 'partial', reason: 'Sample refund', issuedAt: now, currency: 'SAR',
    lines: [{ titleAr: first?.titleAr ?? '', titleEn: first?.titleEn ?? '', variantTitleAr: '', variantTitleEn: '', quantity: 1, amountMinor: total.toString() }],
    shippingMinor: '0', totalMinor: total.toString(), taxMinor: ((total * 15n * 2n + 115n) / 230n).toString(),
  };
}

/** The three sample documents, in the order they take their numbers. */
export function sampleDocuments(seller: { readonly taxNumber: string; readonly nameAr: string; readonly nameEn: string }, unit: UnitIdentity, now: Date, inclusive = true): readonly Omit<DocumentToSign, 'icv' | 'pih' | 'uuid'>[] {
  const invoice = sampleInvoice(seller, now, inclusive);
  const note = sampleNote(invoice, now);
  return [
    { kind: 'invoice', number: 'INV-SAMPLE', issuedAt: now, unit, invoice },
    { kind: 'credit_note', number: 'CN-SAMPLE', issuedAt: now, unit, invoice, note },
    { kind: 'debit_note', number: 'DN-SAMPLE', issuedAt: now, unit, invoice, note: { ...note, number: 'DN-SAMPLE' } },
  ];
}
