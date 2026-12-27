// The Saudi simplified-invoice QR (ZATCA phase 1, spec 18.8): a TLV record, base64 encoded. Each field is one tag byte (1 to 5),
// one length byte, then the UTF-8 bytes: 1 seller name, 2 VAT number, 3 time (ISO 8601), 4 invoice total with VAT, 5 VAT total.
import { AppError } from '../../../kernel/errors.ts';

export interface QrFields {
  readonly sellerName: string;
  readonly taxNumber: string;
  /** The issue time. */
  readonly issuedAt: Date;
  /** Decimal texts such as "115.00" (the amounts as the invoice prints them). */
  readonly totalWithTax: string;
  readonly taxTotal: string;
}

/** An amount in minor units as the decimal text the QR carries; every currency here has two decimals. */
export function decimalText(minor: bigint, digits = 2): string {
  const negative = minor < 0n;
  const abs = (negative ? -minor : minor).toString().padStart(digits + 1, '0');
  return `${negative ? '-' : ''}${abs.slice(0, abs.length - digits)}.${abs.slice(abs.length - digits)}`;
}

function field(tag: number, value: string): Buffer {
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length > 255) throw new AppError('invalid', 'tax.qr_field_too_long', { details: { tag } });
  return Buffer.concat([Buffer.from([tag, bytes.length]), bytes]);
}

/** The TLV record as bytes. */
export function tlvBytes(fields: QrFields): Buffer {
  return Buffer.concat([
    field(1, fields.sellerName),
    field(2, fields.taxNumber),
    field(3, fields.issuedAt.toISOString().replace(/\.\d{3}Z$/u, 'Z')),
    field(4, fields.totalWithTax),
    field(5, fields.taxTotal),
  ]);
}

/** What the QR holds: the TLV record in base64. */
export function qrPayload(fields: QrFields): string {
  return tlvBytes(fields).toString('base64');
}

/** The five fields back out of a payload (the check that a reader would see what the invoice says). */
export function readPayload(payload: string): ReadonlyMap<number, string> {
  const bytes = Buffer.from(payload, 'base64');
  const out = new Map<number, string>();
  let at = 0;
  while (at + 2 <= bytes.length) {
    const tag = bytes[at] ?? 0;
    const length = bytes[at + 1] ?? 0;
    out.set(tag, bytes.subarray(at + 2, at + 2 + length).toString('utf8'));
    at += 2 + length;
  }
  return out;
}
