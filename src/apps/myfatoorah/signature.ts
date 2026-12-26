// The signature of a MyFatoorah webhook (version 2), as its docs give it. For each event the docs list the fields it covers, in an
// order. The signed text is those fields as `Name=value` joined by commas (a field with no value is an empty text); the signature is
// the base64 of the HMAC-SHA256 of that text, keyed by the secret the merchant set in the MyFatoorah portal, and it travels in the
// `MyFatoorah-Signature` header. The docs name no timestamp, tolerance or replay rule.
import { createHmac } from 'node:crypto';

/** The fields of `PAYMENT_STATUS_CHANGED` the signature covers, in order, by their path in the event's `Data`. */
export const PAYMENT_SIGNED: readonly string[] = ['Invoice.Id', 'Invoice.Status', 'Transaction.Status', 'Transaction.PaymentId', 'Invoice.ExternalIdentifier'];

/** The fields of `REFUND_STATUS_CHANGED` the signature covers, in order. */
export const REFUND_SIGNED: readonly string[] = ['Refund.Id', 'Refund.Status', 'Amount.ValueInBaseCurrency', 'ReferencedInvoice.Id'];

function valueAt(data: unknown, path: string): string {
  let current: unknown = data;
  for (const part of path.split('.')) {
    if (typeof current !== 'object' || current === null) return '';
    current = Reflect.get(current, part);
  }
  return typeof current === 'string' || typeof current === 'number' || typeof current === 'boolean' ? String(current) : '';
}

/** The signature MyFatoorah would send for an event's data: what the header must equal. */
export function signatureOf(fields: readonly string[], data: unknown, secret: string): string {
  const signed = fields.map((path) => `${path}=${valueAt(data, path)}`).join(',');
  return createHmac('sha256', secret).update(signed, 'utf8').digest('base64');
}
