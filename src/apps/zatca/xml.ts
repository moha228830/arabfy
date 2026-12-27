// The UBL 2.1 invoice ZATCA reads (spec 18.9, ZTC-4), written in the canonical form its hash is taken over: no space between elements, no
// self-closing element, the namespaces declared once on the root in the order the canonicalisation sorts them, every attribute in name
// order, text escaped the way the canonical form escapes it. So the bytes written, less the three parts the hash leaves out (the
// extensions, the QR reference and the signature placeholder), ARE the canonical bytes: no canonicaliser is run, and the sandbox proves it.
import { decimalText, type InvoiceView } from '../../modules/tax/index.ts';
import type { DocumentToSign } from '../../modules/einvoice/index.ts';
import { OUT_OF_SCOPE, itemsOf, type Category, type Item } from './items.ts';

const NS = {
  invoice: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
  cac: 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
  cbc: 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
  ext: 'urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2',
} as const;

export const ROOT_OPEN = `<Invoice xmlns="${NS.invoice}" xmlns:cac="${NS.cac}" xmlns:cbc="${NS.cbc}" xmlns:ext="${NS.ext}">`;
export const ROOT_CLOSE = '</Invoice>';

/** Text as the canonical form writes it. */
export function esc(text: string): string {
  return text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/\r/gu, '&#xD;');
}

function attr(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/"/gu, '&quot;').replace(/\t/gu, '&#x9;').replace(/\n/gu, '&#xA;').replace(/\r/gu, '&#xD;');
}

/** `<name a="1">text</name>` with the attributes sorted by name, as the canonical form orders them. */
export function el(name: string, text: string, attributes: Readonly<Record<string, string>> = {}): string {
  const attrs = Object.keys(attributes)
    .toSorted()
    .map((k) => ` ${k}="${attr(attributes[k] ?? '')}"`)
    .join('');
  return `<${name}${attrs}>${esc(text)}</${name}>`;
}

const wrap = (name: string, ...inner: readonly string[]): string => `<${name}>${inner.join('')}</${name}>`;

const TYPE_CODE: Readonly<Record<DocumentToSign['kind'], string>> = { invoice: '388', credit_note: '381', debit_note: '383' };

/** The document's date and time in UTC, as ZATCA writes them. */
export function issuedParts(at: Date): { readonly date: string; readonly time: string } {
  const iso = at.toISOString();
  return { date: iso.slice(0, 10), time: `${iso.slice(11, 19)}Z` };
}

const PAYMENT_MEANS: Readonly<Record<string, string>> = { card: '48', manual: '30', cod: '10' };

const money = (cur: string, minor: bigint): string => el('cbc:Amount', decimalText(minor), { currencyID: cur });
const amountEl = (name: string, cur: string, minor: bigint): string => el(name, decimalText(minor), { currencyID: cur });

function taxCategory(category: Category, hundredths: bigint, reason: string, exemptionCode: string, tag: string): string {
  const reasons = category === 'S' ? '' : el('cbc:TaxExemptionReasonCode', category === 'O' ? OUT_OF_SCOPE.code : exemptionCode) + el('cbc:TaxExemptionReason', reason);
  const id = tag === 'cac:TaxCategory' ? el('cbc:ID', category, { schemeAgencyID: '6', schemeID: 'UN/ECE 5305' }) : el('cbc:ID', category);
  const scheme = tag === 'cac:TaxCategory' ? wrap('cac:TaxScheme', el('cbc:ID', 'VAT', { schemeAgencyID: '6', schemeID: 'UN/ECE 5153' })) : wrap('cac:TaxScheme', el('cbc:ID', 'VAT'));
  return `<${tag}>${id}${el('cbc:Percent', decimalText(hundredths))}${tag === 'cac:TaxCategory' ? reasons : ''}${scheme}</${tag}>`;
}

function unitPrice(gross: bigint, units: bigint): string {
  // gross / units in currency units, to six decimals, trailing zeros dropped down to two.
  const micro = (gross * 10_000n * 2n + units) / (2n * units);
  const text = decimalText(micro, 6).replace(/0{1,4}$/u, '');
  return text;
}

function lineXml(item: Item, index: number, cur: string, exemptionCode: string): string {
  const allowance =
    item.discountMinor > 0n
      ? wrap('cac:AllowanceCharge', el('cbc:ChargeIndicator', 'false'), el('cbc:AllowanceChargeReason', 'discount'), money(cur, item.discountMinor))
      : '';
  return wrap(
    'cac:InvoiceLine',
    el('cbc:ID', String(index + 1)),
    el('cbc:InvoicedQuantity', `${item.quantity}.000000`, { unitCode: 'PCE' }),
    amountEl('cbc:LineExtensionAmount', cur, item.extMinor),
    allowance,
    wrap('cac:TaxTotal', amountEl('cbc:TaxAmount', cur, item.taxMinor), amountEl('cbc:RoundingAmount', cur, item.extMinor + item.taxMinor)),
    wrap('cac:Item', el('cbc:Name', item.name), taxCategory(item.category, item.rateHundredths, '', exemptionCode, 'cac:ClassifiedTaxCategory')),
    wrap('cac:Price', el('cbc:PriceAmount', unitPrice(item.grossMinor, item.unitsInt), { currencyID: cur })),
  );
}

function subtotals(items: readonly Item[], cur: string, exemptionCode: string): string {
  const groups = new Map<string, { category: Category; rate: bigint; taxable: bigint; tax: bigint }>();
  for (const i of items) {
    const key = `${i.category}:${String(i.rateHundredths)}`;
    const g = groups.get(key) ?? { category: i.category, rate: i.rateHundredths, taxable: 0n, tax: 0n };
    groups.set(key, { ...g, taxable: g.taxable + i.extMinor, tax: g.tax + i.taxMinor });
  }
  return [...groups.values()]
    .map((g) => wrap('cac:TaxSubtotal', amountEl('cbc:TaxableAmount', cur, g.taxable), amountEl('cbc:TaxAmount', cur, g.tax), taxCategory(g.category, g.rate, g.category === 'O' ? OUT_OF_SCOPE.text : 'Exempt from VAT', exemptionCode, 'cac:TaxCategory')))
    .join('');
}

function party(doc: DocumentToSign): string {
  const u = doc.unit;
  const s = doc.invoice;
  const name = s.seller.nameAr !== '' ? s.seller.nameAr : s.seller.nameEn;
  return wrap(
    'cac:AccountingSupplierParty',
    wrap(
      'cac:Party',
      wrap('cac:PartyIdentification', el('cbc:ID', u.idNumber, { schemeID: u.idScheme })),
      wrap('cac:PostalAddress', el('cbc:StreetName', u.street), el('cbc:BuildingNumber', u.buildingNumber), el('cbc:CitySubdivisionName', u.district), el('cbc:CityName', u.city), el('cbc:PostalZone', u.postalCode), wrap('cac:Country', el('cbc:IdentificationCode', 'SA'))),
      wrap('cac:PartyTaxScheme', el('cbc:CompanyID', s.taxNumber), wrap('cac:TaxScheme', el('cbc:ID', 'VAT'))),
      wrap('cac:PartyLegalEntity', el('cbc:RegistrationName', name)),
    ),
  );
}

function customer(invoice: InvoiceView): string {
  const name = invoice.buyer.name.trim();
  return wrap('cac:AccountingCustomerParty', wrap('cac:Party', name === '' ? '' : wrap('cac:PartyLegalEntity', el('cbc:RegistrationName', name))));
}

export interface XmlPieces {
  /** Everything up to the QR reference (the counter and the previous hash are in it). */
  readonly before: string;
  /** Everything after the signature placeholder. */
  readonly after: string;
  /** The totals, which the QR and the tests read. */
  readonly totalMinor: bigint;
  readonly taxMinor: bigint;
}

/** The document in two pieces with the QR reference and the signature placeholder between them. */
export function xmlPieces(doc: DocumentToSign): XmlPieces {
  const cur = doc.invoice.currency;
  const items = itemsOf(doc);
  const ext = items.reduce((sum, i) => sum + i.extMinor, 0n);
  const tax = items.reduce((sum, i) => sum + i.taxMinor, 0n);
  const when = issuedParts(doc.issuedAt);
  const isNote = doc.kind !== 'invoice';
  const reason = (doc.note?.reason ?? '').trim();
  const code = doc.unit.exemptionCode;
  const reference = isNote ? wrap('cac:BillingReference', wrap('cac:InvoiceDocumentReference', el('cbc:ID', doc.invoice.number))) : '';
  const before =
    el('cbc:ProfileID', 'reporting:1.0') +
    el('cbc:ID', doc.number) +
    el('cbc:UUID', doc.uuid) +
    el('cbc:IssueDate', when.date) +
    el('cbc:IssueTime', when.time) +
    el('cbc:InvoiceTypeCode', TYPE_CODE[doc.kind], { name: '0200000' }) +
    el('cbc:DocumentCurrencyCode', cur) +
    el('cbc:TaxCurrencyCode', cur) +
    reference +
    wrap('cac:AdditionalDocumentReference', el('cbc:ID', 'ICV'), el('cbc:UUID', String(doc.icv))) +
    wrap('cac:AdditionalDocumentReference', el('cbc:ID', 'PIH'), wrap('cac:Attachment', el('cbc:EmbeddedDocumentBinaryObject', doc.pih, { mimeCode: 'text/plain' })));
  const payment = wrap('cac:PaymentMeans', el('cbc:PaymentMeansCode', PAYMENT_MEANS[doc.invoice.paymentMethod] ?? '10'), isNote ? el('cbc:InstructionNote', reason === '' ? 'Refund' : reason) : '');
  const after =
    party(doc) +
    customer(doc.invoice) +
    wrap('cac:Delivery', el('cbc:ActualDeliveryDate', when.date), el('cbc:LatestDeliveryDate', when.date)) +
    payment +
    wrap('cac:TaxTotal', amountEl('cbc:TaxAmount', cur, tax)) +
    wrap('cac:TaxTotal', amountEl('cbc:TaxAmount', cur, tax), subtotals(items, cur, code)) +
    wrap(
      'cac:LegalMonetaryTotal',
      amountEl('cbc:LineExtensionAmount', cur, ext),
      amountEl('cbc:TaxExclusiveAmount', cur, ext),
      amountEl('cbc:TaxInclusiveAmount', cur, ext + tax),
      amountEl('cbc:AllowanceTotalAmount', cur, 0n),
      amountEl('cbc:PrepaidAmount', cur, 0n),
      amountEl('cbc:PayableAmount', cur, ext + tax),
    ) +
    items.map((item, index) => lineXml(item, index, cur, code)).join('');
  return { before, after, totalMinor: ext + tax, taxMinor: tax };
}

/** The text the document's hash is taken over: the root and the document with the three parts left out. */
export const canonicalText = (pieces: XmlPieces): string => ROOT_OPEN + pieces.before + pieces.after + ROOT_CLOSE;
