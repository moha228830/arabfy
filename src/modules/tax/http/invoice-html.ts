// The printable invoice (spec 18.8, INV-10): one HTML page, Arabic from the right by default, English on request. Every text is
// escaped; the QR is the module's own inline SVG, so the page needs no outside service. Light only: it is made for paper.
import { isCurrencyCode, type CurrencyCode } from '../../../kernel/money/currencies.ts';
import { formatMoneyFor } from '../../../kernel/money/display.ts';
import type { CreditNoteView, InvoiceView } from '../application/shapes.ts';

export type PrintLanguage = 'ar' | 'en';

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (text: string): string => text.replaceAll(/[&<>"']/gu, (c) => ESCAPES[c] ?? c);

const WORDS = {
  ar: {
    invoice: 'فاتورة ضريبية مبسّطة',
    creditNote: 'إشعار دائن',
    number: 'رقم الفاتورة',
    noteNumber: 'رقم الإشعار',
    corrects: 'يصحّح الفاتورة',
    reason: 'السبب',
    issued: 'تاريخ الإصدار',
    order: 'رقم الطلب',
    seller: 'البائع',
    buyer: 'المشتري',
    taxNumber: 'الرقم الضريبي',
    item: 'الصنف',
    qty: 'الكمية',
    unit: 'سعر الوحدة',
    discount: 'الخصم',
    taxable: 'الخاضع للضريبة',
    rate: 'النسبة',
    tax: 'الضريبة',
    total: 'المجموع',
    exempt: 'معفى',
    subtotal: 'المجموع الفرعي',
    delivery: 'التوصيل',
    codFee: 'رسم الدفع عند الاستلام',
    taxTotal: 'إجمالي الضريبة',
    grand: 'الإجمالي',
    includes: 'الأسعار شاملة الضريبة',
    excludes: 'الأسعار غير شاملة الضريبة',
    kind: { partial: 'استرداد جزئي', return: 'إرجاع', close: 'إلغاء بعد الدفع' },
    shipping: 'التوصيل المردود',
  },
  en: {
    invoice: 'Simplified Tax Invoice',
    creditNote: 'Credit Note',
    number: 'Invoice no.',
    noteNumber: 'Credit note no.',
    corrects: 'Corrects invoice',
    reason: 'Reason',
    issued: 'Issue date',
    order: 'Order no.',
    seller: 'Seller',
    buyer: 'Buyer',
    taxNumber: 'VAT number',
    item: 'Item',
    qty: 'Qty',
    unit: 'Unit price',
    discount: 'Discount',
    taxable: 'Taxable',
    rate: 'Rate',
    tax: 'Tax',
    total: 'Total',
    exempt: 'Exempt',
    subtotal: 'Subtotal',
    delivery: 'Delivery',
    codFee: 'Cash on delivery fee',
    taxTotal: 'Total tax',
    grand: 'Total',
    includes: 'Prices include tax',
    excludes: 'Prices exclude tax',
    kind: { partial: 'Partial refund', return: 'Return', close: 'Cancelled after payment' },
    shipping: 'Delivery refunded',
  },
} as const;

const STYLE = `body{font:14px/1.6 system-ui,sans-serif;color:#111;background:#fff;margin:24px auto;max-width:820px;padding:0 16px}
h1{font-size:22px;margin:0 0 4px}table{width:100%;border-collapse:collapse;margin:12px 0}th,td{border:1px solid #bbb;padding:6px 8px;text-align:start;vertical-align:top}
th{background:#f2f2f2}.meta{display:grid;grid-template-columns:1fr 1fr;gap:12px}.box{border:1px solid #bbb;padding:8px 12px}.totals{margin-inline-start:auto;max-width:360px}
.totals td:last-child{text-align:end;font-variant-numeric:tabular-nums}.qr{margin:12px 0}.muted{color:#555}@media print{body{margin:0}}`;

function money(minor: string, currency: string, lang: PrintLanguage): string {
  const code: CurrencyCode | undefined = isCurrencyCode(currency) ? currency : undefined;
  return code === undefined ? esc(`${minor} ${currency}`) : esc(formatMoneyFor({ minor: BigInt(minor), currency: code }, lang));
}

function when(date: Date, lang: PrintLanguage): string {
  const iso = date.toISOString();
  return lang === 'ar' ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function shell(lang: PrintLanguage, title: string, body: string): string {
  return `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${esc(title)}</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>${STYLE}</style></head><body>${body}</body></html>`;
}

function party(label: string, name: string, lines: readonly string[]): string {
  return `<div class="box"><strong>${esc(label)}</strong><br>${esc(name)}${lines.filter((l) => l !== '').map((l) => `<br><span class="muted">${esc(l)}</span>`).join('')}</div>`;
}

export function invoiceHtml(invoice: InvoiceView, lang: PrintLanguage = 'ar'): string {
  const w = WORDS[lang];
  const pick = (ar: string, en: string): string => (lang === 'ar' ? ar || en : en || ar);
  const cur = invoice.currency;
  const rows = invoice.lines
    .map((l) => {
      const title = pick(l.titleAr, l.titleEn);
      const variant = pick(l.variantTitleAr, l.variantTitleEn);
      return `<tr><td>${esc(title)}${variant === '' ? '' : ` <span class="muted">${esc(variant)}</span>`}</td><td>${l.quantity}</td><td>${money(l.unitPriceMinor, cur, lang)}</td><td>${money(l.discountShareMinor, cur, lang)}</td><td>${money(l.taxableMinor, cur, lang)}</td><td>${l.exempt ? esc(w.exempt) : `${esc(l.rate)}%`}</td><td>${money(l.taxMinor, cur, lang)}</td><td>${money(l.lineTotalMinor, cur, lang)}</td></tr>`;
    })
    .join('');
  const charge = (label: string, amount: string, tax: string): string => (amount === '0' ? '' : `<tr><td>${esc(label)}</td><td>${money(amount, cur, lang)}</td><td>${money(tax, cur, lang)}</td></tr>`);
  const body = `
<h1>${esc(w.invoice)}</h1>
<p>${esc(w.number)}: <strong dir="ltr">${esc(invoice.number)}</strong> · ${esc(w.issued)}: ${esc(when(invoice.issuedAt, lang))} · ${esc(w.order)}: <span dir="ltr">${invoice.orderNumber}</span></p>
<div class="meta">
${party(w.seller, pick(invoice.seller.nameAr, invoice.seller.nameEn), [pick(invoice.seller.addressAr, invoice.seller.addressEn), `${w.taxNumber}: ${invoice.taxNumber}`])}
${party(w.buyer, invoice.buyer.name, [invoice.buyer.phone, invoice.buyer.address])}
</div>
<table><thead><tr><th>${esc(w.item)}</th><th>${esc(w.qty)}</th><th>${esc(w.unit)}</th><th>${esc(w.discount)}</th><th>${esc(w.taxable)}</th><th>${esc(w.rate)}</th><th>${esc(w.tax)}</th><th>${esc(w.total)}</th></tr></thead><tbody>${rows}</tbody></table>
<table class="totals"><tbody>
<tr><td>${esc(w.subtotal)}</td><td colspan="2">${money(invoice.subtotalMinor, cur, lang)}</td></tr>
${invoice.discountMinor === '0' ? '' : `<tr><td>${esc(w.discount)}</td><td colspan="2">-${money(invoice.discountMinor, cur, lang)}</td></tr>`}
${charge(w.delivery, invoice.deliveryMinor, invoice.deliveryTaxMinor)}
${charge(w.codFee, invoice.codFeeMinor, invoice.codFeeTaxMinor)}
<tr><td>${esc(w.taxTotal)} (${esc(invoice.rate)}%)</td><td colspan="2">${money(invoice.taxMinor, cur, lang)}</td></tr>
<tr><td><strong>${esc(w.grand)}</strong></td><td colspan="2"><strong>${money(invoice.totalMinor, cur, lang)}</strong></td></tr>
</tbody></table>
<p class="muted">${esc(invoice.inclusive ? w.includes : w.excludes)}</p>
${invoice.qr === null ? '' : `<div class="qr" role="img" aria-label="QR">${invoice.qr.svg}</div>`}`;
  return shell(lang, `${w.invoice} ${invoice.number}`, body);
}

export function creditNoteHtml(note: CreditNoteView, lang: PrintLanguage = 'ar'): string {
  const w = WORDS[lang];
  const pick = (ar: string, en: string): string => (lang === 'ar' ? ar || en : en || ar);
  const cur = note.currency;
  const rows = note.lines.map((l) => `<tr><td>${esc(pick(l.titleAr, l.titleEn))}</td><td>${l.quantity}</td><td>${money(l.amountMinor, cur, lang)}</td></tr>`).join('');
  const body = `
<h1>${esc(w.creditNote)}</h1>
<p>${esc(w.noteNumber)}: <strong dir="ltr">${esc(note.number)}</strong> · ${esc(w.corrects)}: <span dir="ltr">${esc(note.invoiceNumber)}</span> · ${esc(w.issued)}: ${esc(when(note.issuedAt, lang))}</p>
<p>${esc(w.kind[note.kind])}${note.reason === '' ? '' : ` · ${esc(w.reason)}: ${esc(note.reason)}`}</p>
${rows === '' ? '' : `<table><thead><tr><th>${esc(w.item)}</th><th>${esc(w.qty)}</th><th>${esc(w.total)}</th></tr></thead><tbody>${rows}</tbody></table>`}
<table class="totals"><tbody>
${note.shippingMinor === '0' ? '' : `<tr><td>${esc(w.shipping)}</td><td>${money(note.shippingMinor, cur, lang)}</td></tr>`}
<tr><td>${esc(w.taxTotal)}</td><td>${money(note.taxMinor, cur, lang)}</td></tr>
<tr><td><strong>${esc(w.grand)}</strong></td><td><strong>${money(note.totalMinor, cur, lang)}</strong></td></tr>
</tbody></table>`;
  return shell(lang, `${w.creditNote} ${note.number}`, body);
}
