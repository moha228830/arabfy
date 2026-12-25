// PAY-12 (spec 18.4): the Paymob gateway app, against a stand-in server that speaks Paymob's documented API (the intention API,
// the hosted checkout, the processed callback signed with HMAC-SHA512, transaction inquiry and refund). No real provider is ever
// called. What the contract test asks of every provider is in provider-contract.test.ts; this file asks what is Paymob's own.
import { describe, expect, it } from 'vitest';
import type { PaymentRequest, RefundRequest } from '../../src/modules/payments/index.ts';
import { paymob, paymobRuntime, paymobStub, STORE } from './stubs/gateway-kit.ts';
import { paymobHmac } from './stubs/paymob-stub.ts';
import { asObject } from './stubs/stub-http.ts';

const REQUEST: PaymentRequest = { storeId: STORE, orderId: '22222222-2222-4222-8222-222222222222', amountMinor: 25_000n, currency: 'EGP', returnUrl: 'https://checkout.example.test/back', idempotencyKey: 'form-1' };
const refundOf = (providerRef: string, amountMinor: bigint, before = 0n, currency = 'EGP'): RefundRequest => ({ storeId: STORE, orderId: REQUEST.orderId, providerRef, amountMinor, currency, idempotencyKey: `r-${amountMinor.toString()}-${before.toString()}`, refundedBeforeMinor: before });

function setup() {
  const stub = paymobStub();
  const runtime = paymobRuntime(stub);
  return { stub, runtime, provider: paymob.create(runtime) };
}

async function started() {
  const s = setup();
  const start = await s.provider.start(REQUEST);
  if (start.kind !== 'redirect') throw new Error('expected a redirect');
  return { ...s, start, orderNo: Number(start.providerRef) };
}

describe('PAY-12: Paymob — starting', () => {
  it('makes an intention for the amount in cents with the merchant’s key and sends the shopper to the hosted checkout', async () => {
    const { stub, start } = await started();
    const url = new URL(start.url);
    expect(`${url.origin}${url.pathname}`).toBe('https://eg.checkout.paymob.com/');
    expect(url.searchParams.get('publicKey')).toBe('egy_pk_test_0123456789abcdef');
    expect(url.searchParams.get('clientSecret')).toMatch(/^egy_csk_test_/u);
    const request = stub.requests.at(-1);
    expect(request).toMatchObject({ method: 'POST', host: 'accept.paymob.com', path: '/v1/intention/' });
    expect(request?.headers['authorization']).toBe(`Token ${stub.secretKey}`);
    expect(request?.json).toMatchObject({ amount: 25_000, currency: 'EGP', special_reference: REQUEST.orderId, redirection_url: REQUEST.returnUrl, payment_methods: [4_000_001] });
    // The items add up to the amount, as the API demands, and no card data is asked or held.
    const items = asObject(request?.json)['items'];
    const sum = Array.isArray(items) ? items.reduce((total: number, item: unknown) => total + Number(asObject(item)['amount']), 0) : -1;
    expect(sum).toBe(25_000);
    expect(JSON.stringify(request?.json)).not.toMatch(/card_number|cvc|expiry/iu);
  });

  it('tells Paymob where to send its callback: the merchant’s own address for the app', async () => {
    const { stub } = await started();
    expect(asObject(stub.requests.at(-1)?.json)['notification_url']).toBe(`https://arabfy.test/v1/apps/${STORE}/paymob/notify`);
  });

  it('offers the wallet too when the merchant gave its integration, and fails without carrying the key when Paymob is down', async () => {
    const stub = paymobStub();
    const both = paymob.create(paymobRuntime(stub, { settings: { wallet_integration_id: '4000002' } }));
    await both.start(REQUEST);
    expect(asObject(stub.requests.at(-1)?.json)['payment_methods']).toEqual([4_000_001, 4_000_002]);
    stub.failNext(1);
    const error = await both.start(REQUEST).then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof Error ? error.message : '').not.toContain('egy_sk_');
  });

  it('refuses to start without the public key it needs to build the checkout address', async () => {
    const stub = paymobStub();
    const bare = paymob.create({ ...paymobRuntime(stub), settings: { card_integration_id: '4000001' } });
    await expect(bare.start(REQUEST)).rejects.toThrow();
  });
});

describe('PAY-12: Paymob — callbacks', () => {
  it('reads a paid callback whose HMAC checks, as a capture of the amount and order Paymob signed', async () => {
    const { stub, provider, start, orderNo } = await started();
    const note = stub.callback(stub.pay(orderNo));
    const event = await provider.parseNotification(note);
    expect(event).toMatchObject({ kind: 'captured', providerRef: start.providerRef, orderId: REQUEST.orderId, amountMinor: 25_000n, currency: 'EGP' });
  });

  it('refuses a callback with no HMAC, a wrong one, one made with another secret, and one whose body was altered after signing', async () => {
    const { stub, provider, orderNo } = await started();
    const transaction = stub.pay(orderNo);
    const good = stub.callback(transaction);
    await expect(provider.parseNotification({ ...good, query: {} })).rejects.toThrow();
    await expect(provider.parseNotification(stub.callback(transaction, { hmac: 'abc' }))).rejects.toThrow();
    await expect(provider.parseNotification(stub.callback(transaction, { hmac: 'a'.repeat(128) }))).rejects.toThrow();
    const other = stub.callback(transaction, { hmac: paymobHmac(JSON.parse(new TextDecoder().decode(good.body)).obj, 'ANOTHERSECRET') });
    await expect(provider.parseNotification(other)).rejects.toThrow();
    await expect(provider.parseNotification(stub.callback(transaction, { tamper: true }))).rejects.toThrow();
    await expect(provider.parseNotification({ body: new TextEncoder().encode('nonsense'), headers: {}, query: { hmac: good.query?.['hmac'] ?? '' } })).rejects.toThrow();
  });

  it('accepts the HMAC in capital letters, and reads a declined callback as a failure', async () => {
    const { stub, provider, start, orderNo } = await started();
    const declined = stub.decline(orderNo);
    const note = stub.callback(declined);
    const shouted = { ...note, query: { hmac: (note.query?.['hmac'] ?? '').toUpperCase() } };
    expect(await provider.parseNotification(shouted)).toMatchObject({ kind: 'failed', providerRef: start.providerRef, orderId: REQUEST.orderId });
  });

  it('ignores a voided or authorised-only transaction, a pending one, and one with no order of ours', async () => {
    const { stub, provider, orderNo } = await started();
    const base = stub.pay(orderNo);
    expect(await provider.parseNotification(stub.callback({ ...base, is_voided: true }))).toBeUndefined();
    expect(await provider.parseNotification(stub.callback({ ...base, is_auth: true }))).toBeUndefined();
    expect(await provider.parseNotification(stub.callback({ ...base, success: false, pending: true }))).toBeUndefined();
    expect(await provider.parseNotification(stub.callback({ ...base, order: { id: base.order.id, merchant_order_id: '' } }))).toBeUndefined();
  });

  it('reads a refund Paymob made as the amount given back', async () => {
    const { stub, provider, start, orderNo } = await started();
    const paid = stub.pay(orderNo);
    const refunded = stub.callback({ ...paid, id: paid.id + 100_000, amount_cents: 5_000, is_refunded: true });
    expect(await provider.parseNotification(refunded)).toMatchObject({ kind: 'refunded', amountMinor: 5_000n, providerRef: start.providerRef });
  });
});

describe('PAY-12: Paymob — refunds and status', () => {
  it('gives back part and then the rest, each once, and the same request again does nothing more', async () => {
    const { stub, provider, start, orderNo } = await started();
    const transaction = stub.pay(orderNo);
    const first = await provider.refund(refundOf(start.providerRef, 10_000n, 0n));
    expect(first).toMatchObject({ kind: 'done' });
    expect(transaction.refunded_amount_cents).toBe(10_000);
    expect(await provider.refund(refundOf(start.providerRef, 10_000n, 0n))).toEqual(first);
    expect(stub.refundCalls()).toBe(1);
    expect(await provider.refund(refundOf(start.providerRef, 15_000n, 10_000n))).toMatchObject({ kind: 'done' });
    expect(transaction.refunded_amount_cents).toBe(25_000);
    expect(stub.refundCalls()).toBe(2);
    // The refund is asked of Paymob in the shape its API takes: strings, the transaction, the cents.
    expect(stub.requests.filter((r) => r.path.endsWith('/refund')).map((r) => r.json)).toEqual([{ transaction_id: String(transaction.id), amount_cents: '10000' }, { transaction_id: String(transaction.id), amount_cents: '15000' }]);
  });

  it('refuses more than was captured, another currency, an unpaid order, an order that is not a number, and an amount of nothing', async () => {
    const { stub, provider, start, orderNo } = await started();
    expect(await provider.refund(refundOf(start.providerRef, 100n))).toMatchObject({ kind: 'refused' });
    stub.pay(orderNo);
    expect(await provider.refund(refundOf(start.providerRef, 90_000n))).toMatchObject({ kind: 'refused' });
    expect(await provider.refund(refundOf(start.providerRef, 100n, 0n, 'SAR'))).toMatchObject({ kind: 'refused' });
    expect(await provider.refund(refundOf(start.providerRef, 0n))).toMatchObject({ kind: 'refused' });
    expect(await provider.refund(refundOf('12; DROP', 100n))).toMatchObject({ kind: 'refused' });
    expect(stub.refundCalls()).toBe(0);
  });

  it('throws, so it is tried again, when Paymob is down for a refund', async () => {
    const { stub, provider, start, orderNo } = await started();
    stub.pay(orderNo);
    stub.failNext(1);
    await expect(provider.refund(refundOf(start.providerRef, 1_000n))).rejects.toThrow();
    expect(stub.refundCalls()).toBe(0);
  });

  it('says where a payment stands', async () => {
    const { stub, provider, start, orderNo } = await started();
    expect(await provider.status(STORE, start.providerRef)).toBe('unknown');
    stub.pay(orderNo);
    expect(await provider.status(STORE, start.providerRef)).toBe('captured');
    await provider.refund(refundOf(start.providerRef, 25_000n));
    expect(await provider.status(STORE, start.providerRef)).toBe('refunded');
  });
});

describe('PAY-12: Paymob — checking the keys', () => {
  it('accepts a good key, rejects a wrong one, and says unreachable when the provider is down', async () => {
    const s = setup();
    expect(await paymob.verify(s.runtime)).toEqual({ ok: true });
    expect(await paymob.verify(paymobRuntime(s.stub, { secrets: { secret_key: 'egy_sk_test_wrongwrongwrong' } }))).toEqual({ ok: false, reason: 'rejected' });
    s.stub.failNext(1);
    expect(await paymob.verify(s.runtime)).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('keeps the secret key and the HMAC secret as keys, and the public key and integration ids as plain settings', () => {
    const secret = paymob.manifest.fields.filter((f) => f.secret).map((f) => f.key);
    expect(secret).toEqual(['secret_key', 'hmac_secret']);
    expect(paymob.manifest.fields.filter((f) => !f.secret).map((f) => f.key)).toEqual(['public_key', 'card_integration_id', 'wallet_integration_id']);
    expect(paymob.manifest.hosts).toEqual(['accept.paymob.com']);
  });
});
