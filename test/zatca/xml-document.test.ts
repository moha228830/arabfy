// ZTC-4: the XML holds every number part A froze (lines, discount, delivery, cash-on-delivery fee, tax, total), in either price mode; its
// sums agree with the frozen total (a mismatch stops the document); and a credit note names the invoice it corrects.
import { describe, expect, it } from 'vitest';
import { itemsOf } from '../../src/apps/zatca/items.ts';
import { xmlPieces } from '../../src/apps/zatca/xml.ts';
import { samples } from './fixtures.ts';

const money = (minor: bigint): string => `${(minor / 100n).toString()}.${(minor % 100n).toString().padStart(2, '0')}`;
const xmlOf = (doc: Parameters<typeof xmlPieces>[0]): string => {
  const p = xmlPieces(doc);
  return p.before + p.after;
};

describe.each([true, false])('ZTC-4: the XML of the sample documents (prices include tax: %s)', (inclusive) => {
  const [invoice, note, debit] = samples(inclusive);
  if (invoice === undefined || note === undefined || debit === undefined) throw new Error('three samples');

  it('holds the frozen totals of the invoice and its tax', () => {
    const xml = xmlOf(invoice);
    const pieces = xmlPieces(invoice);
    expect(pieces.totalMinor).toBe(BigInt(invoice.invoice.totalMinor));
    expect(pieces.taxMinor).toBe(BigInt(invoice.invoice.taxMinor));
    expect(xml).toContain(`<cbc:PayableAmount currencyID="SAR">${money(BigInt(invoice.invoice.totalMinor))}</cbc:PayableAmount>`);
    expect(xml).toContain(`<cbc:TaxAmount currencyID="SAR">${money(BigInt(invoice.invoice.taxMinor))}</cbc:TaxAmount>`);
  });

  it('holds every line, the delivery and the cash-on-delivery fee, each with the frozen tax of part A', () => {
    const xml = xmlOf(invoice);
    const items = itemsOf(invoice);
    expect(items.length).toBe(invoice.invoice.lines.length + 2);
    for (const l of invoice.invoice.lines) {
      expect(xml).toContain(`>${l.titleAr}<`);
      expect(items.some((i) => i.taxMinor === BigInt(l.taxMinor))).toBe(true);
    }
    expect(items.reduce((s, i) => s + i.taxMinor, 0n)).toBe(BigInt(invoice.invoice.taxMinor));
    expect(xml).toContain(">Delivery - توصيل<");
  });

  it('holds the discount as an allowance and the exempt line with its reason', () => {
    const xml = xmlOf(invoice);
    expect(xml).toContain('<cbc:AllowanceChargeReason>');
    expect(xml).toContain('VATEX-SA-29');
    expect(xml).toContain('<cbc:ChargeIndicator>false</cbc:ChargeIndicator>');
  });

  it('writes the invoice type 388 with the simplified code, and the credit note 381 with its invoice', () => {
    expect(xmlOf(invoice)).toContain('<cbc:InvoiceTypeCode name="0200000">388</cbc:InvoiceTypeCode>');
    const xml = xmlOf(note);
    expect(xml).toContain('<cbc:InvoiceTypeCode name="0200000">381</cbc:InvoiceTypeCode>');
    expect(xml).toContain(`<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>${note.invoice.number}</cbc:ID></cac:InvoiceDocumentReference></cac:BillingReference>`);
    expect(xml).toContain('<cbc:InstructionNote>Sample refund</cbc:InstructionNote>');
    expect(xmlOf(debit)).toContain('>383</cbc:InvoiceTypeCode>');
    expect(xmlOf(invoice)).not.toContain('BillingReference');
  });

  it('carries the counter and the previous hash of the chain', () => {
    const xml = xmlOf(note);
    expect(xml).toContain('<cbc:ID>ICV</cbc:ID><cbc:UUID>2</cbc:UUID>');
    expect(xml).toContain(`<cbc:ID>PIH</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${note.pih}</cbc:EmbeddedDocumentBinaryObject>`);
  });

  it('stops a document whose lines do not add up to the frozen total', () => {
    const broken = { ...invoice, invoice: { ...invoice.invoice, totalMinor: (BigInt(invoice.invoice.totalMinor) + 1n).toString() } };
    expect(() => xmlPieces(broken)).toThrow(/add up/u);
  });

  it('has the same note total as part A froze for a credit note', () => {
    const pieces = xmlPieces(note);
    expect(pieces.totalMinor).toBe(BigInt(note.note?.totalMinor ?? '-1'));
    expect(pieces.taxMinor).toBe(BigInt(note.note?.taxMinor ?? '-1'));
  });
});
