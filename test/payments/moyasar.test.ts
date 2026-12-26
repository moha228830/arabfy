// PAY-11 (spec 18.4): the Moyasar gateway app, against a stand-in server that speaks Moyasar's documented API (invoices, payments,
// refunds, webhooks with a merchant token). No real provider is ever called. What the contract test asks of every provider is in
// provider-contract.test.ts; this file asks what is Moyasar's own.
import { describe, expect, it } from 'vitest';
import type { PaymentRequest, RefundRequest } from '../../src/modules/payments/index.ts';
import { moyasar, moyasarRuntime, moyasarStub, STORE } from './stubs/gateway-kit.ts';

const REQUEST: PaymentRequest = { storeId: STORE, orderId: '22222222-2222-4222-8222-222222222222', amountMinor: 12_500n, currency: 'SAR', returnUrl: 'https://checkout.example.test/back', idempotencyKey: 'form-1' };
const refundOf = (providerRef: string, amountMinor: bigint, before = 0n, currency = 'SAR'): RefundRequest => ({ storeId: STORE, orderId: REQUEST.orderId, providerRef, amountMinor, currency, idempotencyKey: `r-${amountMinor.toString()}-${before.toString()}`, refundedBeforeMinor: before });

function setup() {
  const stub = moyasarStub();
  const runtime = moyasarRuntime(stub);
  return { stub, runtime, provider: moyasar.create(runtime) };
}

async function paid() {
  const s = setup();
  const started = await s.provider.start(REQUEST);
  if (started.kind !== 'redirect') throw new Error('expected a redirect');
  const payment = s.stub.pay(started.providerRef);
  return { ...s, started, payment };
}

describe('PAY-11: Moyasar — starting', () => {
  it('makes an invoice for the amount in minor units with the merchant’s key, and sends the shopper to its hosted page', async () => {
    const { stub, provider } = setup();
    const started = await provider.start(REQUEST);
    expect(started.kind).toBe('redirect');
    expect(started.kind === 'redirect' ? started.url : '').toMatch(/^https:\/\/checkout\.moyasar\.com\//u);
    const request = stub.requests.at(-1);
    expect(request).toMatchObject({ method: 'POST', host: 'api.moyasar.com', path: '/v1/invoices' });
    expect(request?.headers['authorization']).toBe(`Basic ${Buffer.from(`${stub.secretKey}:`).toString('base64')}`);
    expect(request?.json).toMatchObject({ amount: 12_500, currency: 'SAR', success_url: REQUEST.returnUrl, back_url: REQUEST.returnUrl });
    // The order is named in what the provider keeps, so a notification can be tied back to it; no card data is asked or held.
    expect(JSON.stringify(request?.json)).toContain(REQUEST.orderId);
    expect(JSON.stringify(request?.json)).not.toMatch(/card|number|cvc/iu);
  });

  it('fails without carrying the key when Moyasar refuses or is down', async () => {
    const { stub, provider } = setup();
    stub.failNext(1);
    await expect(provider.start(REQUEST)).rejects.toThrow();
    const wrong = moyasar.create(moyasarRuntime(stub, { secrets: { secret_key: 'sk_test_WrongWrong123456' } }));
    const error = await wrong.start(REQUEST).then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof Error ? error.message : '').not.toContain('sk_test_');
  });

  it('refuses an amount Moyasar would not take rather than sending it', async () => {
    const { provider } = setup();
    await expect(provider.start({ ...REQUEST, amountMinor: 50n })).rejects.toThrow();
  });
});

describe('PAY-11: Moyasar — notifications', () => {
  it('reads a paid webhook as a capture whose money is what Moyasar says, not what the webhook says', async () => {
    const { stub, provider, started, payment } = await paid();
    const event = await provider.parseNotification(stub.webhook('payment_paid', payment.id));
    expect(event).toMatchObject({ kind: 'captured', providerRef: started.providerRef, orderId: REQUEST.orderId, amountMinor: 12_500n, currency: 'SAR', eventId: `paid:${payment.id}` });
    expect(event?.occurredAt).toBeInstanceOf(Date);
  });

  it('refuses a webhook without the merchant’s token, with a wrong one, or with one of another length', async () => {
    const { stub, provider, payment } = await paid();
    for (const token of ['', 'x', 'whsec-test-token-0002', 'whsec-test-token-00010']) {
      await expect(provider.parseNotification(stub.webhook('payment_paid', payment.id, { token }))).rejects.toThrow();
    }
    const noToken = JSON.stringify({ id: 'e1', type: 'payment_paid', created_at: new Date().toISOString(), data: { id: payment.id } });
    await expect(provider.parseNotification({ body: new TextEncoder().encode(noToken), headers: {} })).rejects.toThrow();
    await expect(provider.parseNotification({ body: new TextEncoder().encode('not json'), headers: {} })).rejects.toThrow();
  });

  it('does not trust a webhook that says paid about a payment Moyasar does not know, or one that is not paid', async () => {
    const { stub, provider, started } = await paid();
    expect(await provider.parseNotification(stub.webhook('payment_paid', 'pay_that_does_not_exist'))).toBeUndefined();
    const declined = setup();
    const startedAgain = await declined.provider.start(REQUEST);
    if (startedAgain.kind !== 'redirect') throw new Error('expected a redirect');
    const failedPayment = declined.stub.decline(startedAgain.providerRef);
    expect(await declined.provider.parseNotification(declined.stub.webhook('payment_paid', failedPayment.id))).toBeUndefined();
    expect(started.providerRef).not.toBe('');
  });

  it('reads a failed webhook, and ignores the kinds it does not act on', async () => {
    const s = setup();
    const started = await s.provider.start(REQUEST);
    if (started.kind !== 'redirect') throw new Error('expected a redirect');
    const failedPayment = s.stub.decline(started.providerRef);
    expect(await s.provider.parseNotification(s.stub.webhook('payment_failed', failedPayment.id))).toMatchObject({ kind: 'failed', providerRef: started.providerRef, orderId: REQUEST.orderId });
    for (const type of ['payment_authorized', 'payment_voided', 'payment_verified', 'card_auth_succeeded']) expect(await s.provider.parseNotification(s.stub.webhook(type, failedPayment.id))).toBeUndefined();
  });

  it('reads a refunded webhook as the total given back', async () => {
    const { stub, provider, started, payment } = await paid();
    await provider.refund(refundOf(started.providerRef, 5_000n));
    expect(await provider.parseNotification(stub.webhook('payment_refunded', payment.id))).toMatchObject({ kind: 'refunded', amountMinor: 5_000n, providerRef: started.providerRef });
  });
});

describe('PAY-11: Moyasar — refunds and status', () => {
  it('gives back part and then the rest, each once, and the same request again does nothing more', async () => {
    const { stub, provider, started, payment } = await paid();
    const first = await provider.refund(refundOf(started.providerRef, 5_000n, 0n));
    expect(first).toMatchObject({ kind: 'done' });
    expect(stub.payments.get(payment.id)?.refunded).toBe(5_000);
    expect(await provider.refund(refundOf(started.providerRef, 5_000n, 0n))).toEqual(first);
    expect(stub.refundCalls()).toBe(1);
    expect(await provider.refund(refundOf(started.providerRef, 7_500n, 5_000n))).toMatchObject({ kind: 'done' });
    expect(stub.payments.get(payment.id)?.refunded).toBe(12_500);
    expect(stub.refundCalls()).toBe(2);
  });

  it('refuses more than was captured, another currency, a payment never paid, and an amount of nothing', async () => {
    const { provider, started } = await paid();
    expect(await provider.refund(refundOf(started.providerRef, 20_000n))).toMatchObject({ kind: 'refused' });
    expect(await provider.refund(refundOf(started.providerRef, 100n, 0n, 'EGP'))).toMatchObject({ kind: 'refused' });
    expect(await provider.refund(refundOf(started.providerRef, 0n))).toMatchObject({ kind: 'refused' });
    const unpaid = setup();
    const start = await unpaid.provider.start(REQUEST);
    if (start.kind !== 'redirect') throw new Error('expected a redirect');
    expect(await unpaid.provider.refund(refundOf(start.providerRef, 100n))).toMatchObject({ kind: 'refused' });
    expect(unpaid.stub.refundCalls()).toBe(0);
  });

  it('throws, so it is tried again, when Moyasar is down for a refund', async () => {
    const { stub, provider, started } = await paid();
    stub.failNext(1);
    await expect(provider.refund(refundOf(started.providerRef, 1_000n))).rejects.toThrow();
    expect(stub.refundCalls()).toBe(0);
    expect(await provider.refund(refundOf(started.providerRef, 1_000n))).toMatchObject({ kind: 'done' });
  });

  it('says where a payment stands', async () => {
    const s = setup();
    const started = await s.provider.start(REQUEST);
    if (started.kind !== 'redirect') throw new Error('expected a redirect');
    expect(await s.provider.status(STORE, started.providerRef)).toBe('pending');
    s.stub.pay(started.providerRef);
    expect(await s.provider.status(STORE, started.providerRef)).toBe('captured');
    expect(await s.provider.status(STORE, 'inv_nothing')).toBe('unknown');
  });
});

describe('PAY-11: Moyasar — checking the keys', () => {
  it('accepts good keys, rejects wrong ones, and says unreachable when the provider is down', async () => {
    const s = setup();
    expect(await moyasar.verify(s.runtime)).toEqual({ ok: true });
    expect(await moyasar.verify(moyasarRuntime(s.stub, { secrets: { secret_key: 'sk_test_WrongWrong123456' } }))).toEqual({ ok: false, reason: 'rejected' });
    s.stub.failNext(1);
    expect(await moyasar.verify(s.runtime)).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('asks only for fields it needs to keep as keys: the secret key and the webhook token are secret fields, the rest is not', () => {
    const secret = moyasar.manifest.fields.filter((f) => f.secret).map((f) => f.key);
    expect(secret).toEqual(['secret_key', 'webhook_secret']);
    expect(moyasar.manifest.hosts).toEqual(['api.moyasar.com']);
  });
});
