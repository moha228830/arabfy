// The signature of a delivery (spec 18.12): HMAC-SHA256, keyed with the whole secret string, over `<timestamp>.<body>`.
// During a rotation every live secret signs, comma separated.
import { createHmac, randomBytes } from 'node:crypto';

export const SIGNATURE_HEADERS = {
  id: 'arabfy-webhook-id',
  topic: 'arabfy-webhook-topic',
  timestamp: 'arabfy-webhook-timestamp',
  signature: 'arabfy-webhook-signature',
} as const;

export function newSigningSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}

export function signatureOf(secrets: readonly string[], timestamp: number, body: string): string {
  return secrets.map((secret) => `v1=${createHmac('sha256', secret).update(`${String(timestamp)}.${body}`, 'utf8').digest('hex')}`).join(',');
}
