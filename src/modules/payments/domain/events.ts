// A payment event as plain JSON and back (spec 18.4): the inbound entry writes what an app read out of a notification, the
// worker reads it later and the payments module handles it. Amounts travel as text, so nothing is lost to a float.
import type { PaymentEvent } from './provider.ts';

type Kind = PaymentEvent['kind'];
const KINDS: Readonly<Record<Kind, true>> = { captured: true, failed: true, refunded: true };
const isKind = (value: string): value is Kind => Object.hasOwn(KINDS, value);

export function encodeEvent(event: PaymentEvent): Record<string, unknown> {
  return {
    kind: event.kind,
    providerRef: event.providerRef,
    orderId: event.orderId,
    eventId: event.eventId,
    ...('amountMinor' in event ? { amountMinor: event.amountMinor.toString() } : {}),
    ...('currency' in event ? { currency: event.currency } : {}),
    ...('reason' in event ? { reason: event.reason } : {}),
  };
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const digits = (value: unknown): bigint | undefined => (typeof value === 'string' && /^[0-9]{1,18}$/u.test(value) ? BigInt(value) : undefined);

/** The event a payload stands for; undefined for one that is not an event of ours (a row from another version). */
export function decodeEvent(payload: Readonly<Record<string, unknown>>): PaymentEvent | undefined {
  const providerRef = text(payload['providerRef']);
  const orderId = text(payload['orderId']);
  const eventId = text(payload['eventId']);
  const kind = text(payload['kind']);
  if (providerRef === '' || orderId === '' || eventId === '' || !isKind(kind)) return undefined;
  const base = { providerRef, orderId, eventId };
  const amountMinor = digits(payload['amountMinor']);
  const currency = text(payload['currency']);
  const reason = text(payload['reason']);
  const made: Readonly<Record<Kind, PaymentEvent | undefined>> = {
    captured: amountMinor === undefined || currency === '' ? undefined : { kind: 'captured', ...base, amountMinor, currency },
    refunded: amountMinor === undefined ? undefined : { kind: 'refunded', ...base, amountMinor },
    failed: { kind: 'failed', ...base, reason },
  };
  return made[kind];
}
