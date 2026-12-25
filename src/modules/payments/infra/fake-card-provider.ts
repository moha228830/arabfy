// A card provider that exists only in tests (spec 18.3): it answers from memory, and its notifications are signed with
// HMAC-SHA256 over the raw body, the way a real gateway's are. It is never in the list a production start builds.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { IncomingNotification, PaymentEvent, PaymentProvider, PaymentRequest, PaymentState, PaymentStart, RefundRequest, RefundResult } from '../domain/provider.ts';

export const FAKE_SIGNATURE_HEADER = 'x-fake-signature';

interface Payment {
  readonly orderId: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  state: PaymentState;
  refundedMinor: bigint;
}

const BODY = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('captured'), eventId: z.string(), providerRef: z.string(), orderId: z.string(), amountMinor: z.string().regex(/^\d+$/u), currency: z.string() }),
  z.strictObject({ type: z.literal('failed'), eventId: z.string(), providerRef: z.string(), orderId: z.string(), reason: z.string() }),
  z.strictObject({ type: z.literal('refunded'), eventId: z.string(), providerRef: z.string(), orderId: z.string(), amountMinor: z.string().regex(/^\d+$/u) }),
]);

export type FakeNotification = z.input<typeof BODY>;

export interface FakeCardProvider extends PaymentProvider {
  /** The body and headers the provider's server would send for this event, signed. */
  notification(event: FakeNotification): IncomingNotification;
  /** The headers that sign this exact text (a test that sends its own bytes). */
  signText(text: string): Record<string, string>;
  /** The same body signed with another secret: what a forger sends. */
  forged(event: FakeNotification): IncomingNotification;
  /** What this provider knows of a payment, for a test to read. */
  payment(providerRef: string): Readonly<Payment> | undefined;
  /** Every refund asked of it, by idempotency key. */
  readonly refunds: ReadonlyMap<string, RefundRequest>;
  /** How many payments it started. */
  readonly started: number;
  /** Makes the next `start` fail, as a provider that is down does. */
  failNextStart: boolean;
  /** Makes refunds be refused. */
  refuseRefunds: boolean;
}

const sign = (body: string, key: string): string => createHmac('sha256', key).update(body).digest('hex');
function signed(event: FakeNotification, key: string): IncomingNotification {
  const body = JSON.stringify(event);
  return { body: new TextEncoder().encode(body), headers: { [FAKE_SIGNATURE_HEADER]: sign(body, key) } };
}
const refusal = (reason: string): Promise<RefundResult> => Promise.resolve({ kind: 'refused', reason });

export function createFakeCardProvider(secret = 'test-secret'): FakeCardProvider {
  let started = 0;
  const byRef = new Map<string, Payment>();
  const byKey = new Map<string, string>();
  const refundsByKey = new Map<string, { request: RefundRequest; ref: string }>();
  const refunds = new Map<string, RefundRequest>();

  const provider: FakeCardProvider = {
    method: 'card',
    get started() {
      return started;
    },
    failNextStart: false,
    refuseRefunds: false,
    refunds,

    start(request: PaymentRequest): Promise<PaymentStart> {
      if (provider.failNextStart) {
        provider.failNextStart = false;
        return Promise.reject(new Error('the fake provider is down'));
      }
      const known = byKey.get(request.idempotencyKey);
      if (known !== undefined) return Promise.resolve({ kind: 'redirect', url: `https://pay.fake.test/${known}`, providerRef: known });
      const providerRef = `fakepay_${String(byRef.size + 1).padStart(6, '0')}_${request.orderId.slice(0, 8)}`;
      byRef.set(providerRef, { orderId: request.orderId, amountMinor: request.amountMinor, currency: request.currency, state: 'pending', refundedMinor: 0n });
      byKey.set(request.idempotencyKey, providerRef);
      started += 1;
      return Promise.resolve({ kind: 'redirect', url: `https://pay.fake.test/${providerRef}`, providerRef });
    },

    parseNotification(notification: IncomingNotification): Promise<PaymentEvent | undefined> {
      const text = new TextDecoder().decode(notification.body);
      const given = Buffer.from(notification.headers[FAKE_SIGNATURE_HEADER] ?? '', 'hex');
      const wanted = Buffer.from(sign(text, secret), 'hex');
      if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return Promise.reject(new Error('bad signature'));
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return Promise.resolve(undefined);
      }
      const parsed = BODY.safeParse(json);
      if (!parsed.success) return Promise.resolve(undefined);
      const body = parsed.data;
      const payment = byRef.get(body.providerRef);
      if (body.type === 'captured') {
        if (payment !== undefined) payment.state = 'captured';
        return Promise.resolve({ kind: 'captured', providerRef: body.providerRef, orderId: body.orderId, amountMinor: BigInt(body.amountMinor), currency: body.currency, eventId: body.eventId });
      }
      if (body.type === 'failed') {
        if (payment !== undefined) payment.state = 'failed';
        return Promise.resolve({ kind: 'failed', providerRef: body.providerRef, orderId: body.orderId, reason: body.reason, eventId: body.eventId });
      }
      return Promise.resolve({ kind: 'refunded', providerRef: body.providerRef, orderId: body.orderId, amountMinor: BigInt(body.amountMinor), eventId: body.eventId });
    },

    refund(request: RefundRequest): Promise<RefundResult> {
      const done = refundsByKey.get(request.idempotencyKey);
      if (done !== undefined) return Promise.resolve({ kind: 'done', providerRef: done.ref });
      const payment = byRef.get(request.providerRef);
      if (provider.refuseRefunds) return refusal('refused');
      if (payment === undefined || payment.state === 'pending' || payment.state === 'failed') return refusal('not captured');
      if (request.currency !== payment.currency) return refusal('currency');
      if (request.amountMinor <= 0n || payment.refundedMinor + request.amountMinor > payment.amountMinor) return refusal('more than was captured');
      payment.refundedMinor += request.amountMinor;
      payment.state = payment.refundedMinor === payment.amountMinor ? 'refunded' : 'captured';
      const ref = `fakerefund_${String(refundsByKey.size + 1).padStart(6, '0')}`;
      refundsByKey.set(request.idempotencyKey, { request, ref });
      refunds.set(request.idempotencyKey, request);
      return Promise.resolve({ kind: 'done', providerRef: ref });
    },

    status(_storeId: string, providerRef: string): Promise<PaymentState> {
      return Promise.resolve(byRef.get(providerRef)?.state ?? 'unknown');
    },

    signText: (text) => ({ [FAKE_SIGNATURE_HEADER]: sign(text, secret) }),
    notification: (event) => signed(event, secret),
    forged: (event) => signed(event, `${secret}-forged`),
    payment: (providerRef) => byRef.get(providerRef),
  };
  return provider;
}
