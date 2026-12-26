// PAY-17 to PAY-21 (spec 18.4): the MyFatoorah gateway app, against a stand-in server that speaks its documented API (the v3 payment
// that makes an invoice with a hosted page, the invoice read, the v2 status and refund calls keyed by the invoice number, and the
// version 2 webhook signed with HMAC-SHA256). No real provider is ever called here. What every provider must do is in
// provider-contract.test.ts; this file asks what is MyFatoorah's own: its addresses, its three-decimal currencies, its signature.
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { manifestProblems, servesCurrency } from '../../src/modules/apps/index.ts';
import type { PaymentRequest, RefundRequest } from '../../src/modules/payments/index.ts';
import { myfatoorah, myfatoorahRuntime, myfatoorahStub, STORE } from './stubs/gateway-kit.ts';
import { myfatoorahSignature } from './stubs/myfatoorah-stub.ts';
import { asObject } from './stubs/stub-http.ts';

const ORDER = '22222222-2222-4222-8222-222222222222';
const REQUEST: PaymentRequest = { storeId: STORE, orderId: ORDER, amountMinor: 12_345n, currency: 'KWD', returnUrl: 'https://checkout.example.test/back', idempotencyKey: 'form-1' };
const refundOf = (providerRef: string, amountMinor: bigint, before = 0n, currency = 'KWD'): RefundRequest => ({ storeId: STORE, orderId: ORDER, providerRef, amountMinor, currency, idempotencyKey: `r-${amountMinor.toString()}-${before.toString()}`, refundedBeforeMinor: before });

function setup(baseCurrency = 'KWD', settings: Record<string, string> = {}) {
  const stub = myfatoorahStub(undefined, undefined, baseCurrency);
  const runtime = myfatoorahRuntime(stub, { settings });
  return { stub, runtime, provider: myfatoorah.create(runtime) };
}

/** The region of the account that keeps its money in a currency. */
const REGION_OF: Readonly<Record<string, string>> = { KWD: 'kw', BHD: 'kw', OMR: 'kw', JOD: 'kw', SAR: 'sa', AED: 'ae', QAR: 'qa', EGP: 'eg' };

async function started(request: PaymentRequest = REQUEST, baseCurrency = request.currency, settings: Record<string, string> = {}) {
  const s = setup(baseCurrency, { region: REGION_OF[request.currency] ?? 'kw', ...settings });
  const start = await s.provider.start(request);
  if (start.kind !== 'redirect') throw new Error('expected a redirect');
  return { ...s, start };
}

const bodyOf = (note: { body: Uint8Array }): Record<string, unknown> => asObject(JSON.parse(new TextDecoder().decode(note.body)));
const bytes = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

describe('PAY-17: MyFatoorah — what the app is', () => {
  it('has an acceptable manifest for the eight countries and currencies it serves, with both languages and no Latin name inside Arabic text', () => {
    const { manifest } = myfatoorah;
    expect(manifestProblems(manifest)).toEqual([]);
    expect([...manifest.countries].toSorted()).toEqual(['AE', 'BH', 'EG', 'JO', 'KW', 'OM', 'QA', 'SA']);
    expect([...manifest.currencies].toSorted()).toEqual(['AED', 'BHD', 'EGP', 'JOD', 'KWD', 'OMR', 'QAR', 'SAR']);
    expect(manifest.kind).toBe('payment');
    expect(manifest.method).toBe('card');
    expect(manifest.name.ar).toBe('ماي فاتورة');
    expect(`${manifest.description.ar}${manifest.fields.map((f) => `${f.label.ar}${f.help?.ar ?? ''}`).join('')}`).not.toMatch(/myfatoorah/iu);
  });

  it('keeps the token and the webhook secret as keys, the environment and the region as plain settings, and calls the documented hosts only', () => {
    const { manifest } = myfatoorah;
    expect(manifest.fields.filter((f) => f.secret).map((f) => f.key)).toEqual(['api_token', 'webhook_secret']);
    expect(manifest.fields.filter((f) => !f.secret).map((f) => f.key)).toEqual(['environment', 'region']);
    expect(manifest.fields.every((f) => f.required)).toBe(true);
    expect([...manifest.hosts].toSorted()).toEqual(['api-ae.myfatoorah.com', 'api-eg.myfatoorah.com', 'api-qa.myfatoorah.com', 'api-sa.myfatoorah.com', 'api.myfatoorah.com', 'apitest.myfatoorah.com']);
  });

  it('is offered to a store whose country it serves, and not to one it does not', () => {
    for (const currency of ['KWD', 'SAR', 'AED', 'QAR', 'BHD', 'OMR', 'EGP']) expect(servesCurrency(myfatoorah.manifest, currency), currency).toBe(true);
    for (const currency of ['USD', 'EUR', 'GBP', 'TRY']) expect(servesCurrency(myfatoorah.manifest, currency), currency).toBe(false);
  });
});

describe('PAY-18: MyFatoorah — starting', () => {
  it('makes a payment with the merchant’s token and sends the shopper to the hosted payment page, with nothing of a card in the call', async () => {
    const { stub, start } = await started();
    expect(start.url).toMatch(/^https:\/\/demo\.myfatoorah\.com\//u);
    expect(start.providerRef).toMatch(/^[0-9]+$/u);
    const request = stub.requests.at(-1);
    expect(request).toMatchObject({ method: 'POST', host: 'apitest.myfatoorah.com', path: '/v3/payments' });
    expect(request?.headers['authorization']).toBe(`Bearer ${stub.token}`);
    expect(request?.json).toMatchObject({
      Order: { Amount: 12.345, Currency: 'KWD', ExternalIdentifier: ORDER },
      IntegrationUrls: { Redirection: REQUEST.returnUrl, Webhook: `https://arabfy.test/v1/apps/${STORE}/myfatoorah/notify` },
    });
    expect(JSON.stringify(request?.json)).not.toMatch(/SourceOfFund|SecurityCode|ExpiryMonth|"Card"/u);
  });

  it.each([
    ['test', 'kw', 'apitest.myfatoorah.com'],
    ['test', 'sa', 'apitest.myfatoorah.com'],
    ['live', 'kw', 'api.myfatoorah.com'],
    ['live', 'sa', 'api-sa.myfatoorah.com'],
    ['live', 'ae', 'api-ae.myfatoorah.com'],
    ['live', 'qa', 'api-qa.myfatoorah.com'],
    ['live', 'eg', 'api-eg.myfatoorah.com'],
  ])('calls the %s environment of region %s at %s, the host MyFatoorah documents for it', async (environment, region, host) => {
    const currency = { kw: 'KWD', sa: 'SAR', ae: 'AED', qa: 'QAR', eg: 'EGP' }[region] ?? 'KWD';
    const { stub } = await started({ ...REQUEST, currency, amountMinor: 5_000n }, currency, { environment, region });
    expect(stub.requests.at(-1)?.host).toBe(host);
  });

  it('refuses to start when it is not configured, or for a currency the region of the account does not hold, before calling anyone', async () => {
    const stub = myfatoorahStub();
    const bare = myfatoorah.create({ ...myfatoorahRuntime(stub), settings: {} });
    await expect(bare.start(REQUEST)).rejects.toThrow();
    const other = myfatoorah.create(myfatoorahRuntime(stub, { settings: { region: 'sa' } }));
    await expect(other.start(REQUEST)).rejects.toThrow();
    const noToken = myfatoorah.create({ ...myfatoorahRuntime(stub), secrets: {} });
    await expect(noToken.start(REQUEST)).rejects.toThrow();
    expect(stub.requests).toEqual([]);
  });

  it('fails without carrying the token when MyFatoorah is down, refuses, or answers with nonsense', async () => {
    const { stub, runtime } = setup();
    const provider = myfatoorah.create(runtime);
    stub.failNext(1);
    const down = await provider.start(REQUEST).then(() => undefined, (e: unknown) => e);
    expect(down).toBeInstanceOf(Error);
    expect(down instanceof Error ? down.message : '').not.toContain(stub.token);
    const wrong = myfatoorah.create(myfatoorahRuntime(stub, { secrets: { api_token: 'SK_KWT_wrongwrongwrongwrongwrong' } }));
    const refused = await wrong.start(REQUEST).then(() => undefined, (e: unknown) => e);
    expect(refused).toBeInstanceOf(Error);
    expect(refused instanceof Error ? refused.message : '').not.toContain('SK_KWT_wrong');
  });
});

describe('PAY-19: MyFatoorah — currencies with three decimals', () => {
  it('sends a dinar amount with its three digits and reads the same amount back from the payment, in whole minor units', async () => {
    const { stub, provider, start } = await started({ ...REQUEST, amountMinor: 1n });
    expect(asObject(asObject(stub.requests.at(-1)?.json)['Order'])['Amount']).toBe(0.001);
    const paid = await provider.parseNotification(stub.paymentWebhook(start.providerRef, stub.pay(start.providerRef)));
    expect(paid).toMatchObject({ kind: 'captured', amountMinor: 1n, currency: 'KWD' });
    const other = await started({ ...REQUEST, amountMinor: 12_345n });
    const event = await other.provider.parseNotification(other.stub.paymentWebhook(other.start.providerRef, other.stub.pay(other.start.providerRef)));
    expect(event).toMatchObject({ kind: 'captured', amountMinor: 12_345n, currency: 'KWD' });
    expect(typeof (event?.kind === 'captured' ? event.amountMinor : 0)).toBe('bigint');
  });

  it.each([
    ['BHD', 9_999n, 9.999],
    ['OMR', 100_000n, 100],
    ['KWD', 1_000_000_001n, 1_000_000.001],
    ['SAR', 25_050n, 250.5],
    ['AED', 1n, 0.01],
    ['EGP', 12_345_678n, 123_456.78],
  ])('sends %s %s minor units as %s and reads them back unchanged', async (currency, amountMinor, sent) => {
    const { stub, provider, start } = await started({ ...REQUEST, currency, amountMinor });
    expect(asObject(asObject(stub.requests.at(-1)?.json)['Order'])['Amount']).toBe(sent);
    expect(await provider.parseNotification(stub.paymentWebhook(start.providerRef, stub.pay(start.providerRef)))).toMatchObject({ kind: 'captured', amountMinor, currency });
  });

  it('gives back dinars in three digits too, and counts what was given back in minor units', async () => {
    const { stub, provider, start } = await started();
    stub.pay(start.providerRef);
    expect(await provider.refund(refundOf(start.providerRef, 1_234n))).toMatchObject({ kind: 'done' });
    expect(asObject(stub.requests.filter((r) => r.path === '/v2/MakeRefund').at(-1)?.json)['Amount']).toBe(1.234);
    // The same again is the same refund: what the server says it gave back is 1.234, and that is what was asked.
    expect(await provider.refund(refundOf(start.providerRef, 1_234n))).toMatchObject({ kind: 'done' });
    expect(stub.refundCalls()).toBe(1);
    // 12.345 paid, 1.234 given back: the rest is 11.111 and one more minor unit is more than was paid.
    expect(await provider.refund(refundOf(start.providerRef, 11_112n, 1_234n))).toMatchObject({ kind: 'refused' });
    expect(await provider.refund(refundOf(start.providerRef, 11_111n, 1_234n))).toMatchObject({ kind: 'done' });
    expect(await provider.status(STORE, start.providerRef)).toBe('refunded');
  });

  it('refuses an amount that cannot be written exactly as a number', async () => {
    const { provider } = setup();
    await expect(provider.start({ ...REQUEST, amountMinor: 2n ** 60n })).rejects.toThrow();
    await expect(provider.start({ ...REQUEST, amountMinor: -5n })).rejects.toThrow();
  });
});

describe('PAY-20: MyFatoorah — notifications', () => {
  it('reads a paid notification whose signature checks as a capture of the amount and order MyFatoorah’s own answer gives', async () => {
    const { stub, provider, start } = await started();
    const note = stub.paymentWebhook(start.providerRef, stub.pay(start.providerRef));
    const event = await provider.parseNotification(note);
    expect(event).toMatchObject({ kind: 'captured', providerRef: start.providerRef, orderId: ORDER, amountMinor: 12_345n, currency: 'KWD' });
    expect(event?.occurredAt?.toISOString()).toBe('2030-01-01T00:00:00.000Z');
    // It asked MyFatoorah for the invoice with the merchant’s own token: the body is a pointer, not a source of facts.
    const read = stub.requests.filter((r) => r.path.startsWith('/v3/invoices/')).at(-1);
    expect(read?.headers['authorization']).toBe(`Bearer ${stub.token}`);
  });

  it('refuses a notification with no signature, a wrong one, one made with another secret, one whose body was altered after signing, and one that is not JSON', async () => {
    const { stub, provider, start } = await started();
    const transaction = stub.pay(start.providerRef);
    await expect(provider.parseNotification(stub.paymentWebhook(start.providerRef, transaction, { unsigned: true }))).rejects.toThrow();
    await expect(provider.parseNotification(stub.paymentWebhook(start.providerRef, transaction, { signature: 'abc' }))).rejects.toThrow();
    await expect(provider.parseNotification(stub.paymentWebhook(start.providerRef, transaction, { signature: '' }))).rejects.toThrow();
    await expect(provider.parseNotification(stub.paymentWebhook(start.providerRef, transaction, { secret: 'another-secret-entirely-0000' }))).rejects.toThrow();
    await expect(provider.parseNotification(stub.paymentWebhook(start.providerRef, transaction, { tamperStatus: 'PENDING' }))).rejects.toThrow();
    const good = stub.paymentWebhook(start.providerRef, transaction);
    await expect(provider.parseNotification({ body: new TextEncoder().encode('nonsense'), headers: good.headers })).rejects.toThrow();
    await expect(provider.parseNotification({ body: good.body, headers: { ...good.headers, 'myfatoorah-signature': (good.headers['myfatoorah-signature'] ?? '').toLowerCase() } })).rejects.toThrow();
    // Nothing of any of this reached the provider's API: a forged notice costs one hash, not a call.
    expect(stub.requests.filter((r) => r.path.startsWith('/v3/invoices/'))).toEqual([]);
  });

  it('refuses a notification when the merchant has no webhook secret yet', async () => {
    const { stub, start } = await started();
    const note = stub.paymentWebhook(start.providerRef, stub.pay(start.providerRef));
    const without = myfatoorah.create(myfatoorahRuntime(stub, { secrets: { webhook_secret: '' } }));
    await expect(without.parseNotification(note)).rejects.toThrow();
    const none = myfatoorah.create({ ...myfatoorahRuntime(stub), secrets: { api_token: stub.token } });
    await expect(none.parseNotification(note)).rejects.toThrow();
  });

  it('takes the amount from MyFatoorah’s answer and not from the notification body, which the signature does not cover', async () => {
    const { stub, provider, start } = await started();
    const note = stub.paymentWebhook(start.providerRef, stub.pay(start.providerRef));
    const body = bodyOf(note);
    const data = asObject(body['Data']);
    const lying = { ...body, Data: { ...data, Amount: { ...asObject(data['Amount']), ValueInDisplayCurrency: '0.001', ValueInBaseCurrency: '0.001' } } };
    expect(await provider.parseNotification({ body: bytes(lying), headers: note.headers })).toMatchObject({ kind: 'captured', amountMinor: 12_345n });
  });

  it('does not believe a signed claim of payment that MyFatoorah’s own answer does not bear out, and asks to be told again', async () => {
    const { stub, provider, start } = await started();
    const claim = stub.paymentWebhook(start.providerRef, { id: '1', status: 'SUCCESS', paymentId: '0707000000000000001' }, { invoiceStatus: 'PAID' });
    await expect(provider.parseNotification(claim)).rejects.toThrow();
    // The same claim about a payment that was made is believed.
    const real = stub.pay(start.providerRef);
    expect(await provider.parseNotification(stub.paymentWebhook(start.providerRef, real))).toMatchObject({ kind: 'captured' });
  });

  it('does not believe a signed claim of payment for an invoice that has attempts but no successful one, nor one naming a payment that is not the paid one', async () => {
    const { stub, provider, start } = await started();
    const declined = stub.decline(start.providerRef);
    // The invoice exists with a declined attempt and is still open: a claim that it was paid is not borne out.
    await expect(provider.parseNotification(stub.paymentWebhook(start.providerRef, { ...declined, status: 'SUCCESS' }, { invoiceStatus: 'PAID' }))).rejects.toThrow();
    const paid = stub.pay(start.providerRef);
    // Paid now, but the claim names another payment id than the one that succeeded.
    await expect(provider.parseNotification(stub.paymentWebhook(start.providerRef, { ...paid, paymentId: '0707999999999999999' }))).rejects.toThrow();
    expect(await provider.parseNotification(stub.paymentWebhook(start.providerRef, paid))).toMatchObject({ kind: 'captured', amountMinor: 12_345n });
  });

  it('ignores a notification about an invoice that is not an order of ours: no external identifier, in a payment or a refund', async () => {
    const { stub, provider, start } = await started();
    const transaction = stub.pay(start.providerRef);
    await provider.refund(refundOf(start.providerRef, 1_000n));
    const refundId = stub.invoices.get(start.providerRef)?.refunds[0]?.id ?? 0;
    const invoice = stub.invoices.get(start.providerRef);
    if (invoice === undefined) throw new Error('no invoice');
    invoice.externalIdentifier = '';
    expect(await provider.parseNotification(stub.paymentWebhook(start.providerRef, transaction))).toBeUndefined();
    expect(await provider.parseNotification(stub.refundWebhook(start.providerRef, refundId))).toBeUndefined();
  });

  it('reads the same notification twice as the same event, so the entry records it once', async () => {
    const { stub, provider, start } = await started();
    const note = stub.paymentWebhook(start.providerRef, stub.pay(start.providerRef));
    const first = await provider.parseNotification(note);
    const second = await provider.parseNotification(note);
    expect(second).toEqual(first);
    expect(first?.eventId).toMatch(/^paid:/u);
  });

  it('reads a declined payment as a failure of the order it signs, and ignores one still being worked on, an authorisation and an event it does not read', async () => {
    const { stub, provider, start } = await started();
    const declined = stub.decline(start.providerRef);
    expect(await provider.parseNotification(stub.paymentWebhook(start.providerRef, declined))).toMatchObject({ kind: 'failed', providerRef: start.providerRef, orderId: ORDER });
    expect(await provider.parseNotification(stub.paymentWebhook(start.providerRef, { ...declined, status: 'INPROGRESS' }))).toBeUndefined();
    expect(await provider.parseNotification(stub.paymentWebhook(start.providerRef, { ...declined, status: 'AUTHORIZE' }))).toBeUndefined();
    expect(await provider.parseNotification(stub.otherWebhook())).toBeUndefined();
    // A decline signed with the wrong secret is refused like any other.
    await expect(provider.parseNotification(stub.paymentWebhook(start.providerRef, declined, { secret: 'nope-nope-nope-nope-nope' }))).rejects.toThrow();
  });

  it('checks the signature over the fields the docs list, in their order, with an empty value for a missing one', async () => {
    const { stub, provider, start } = await started();
    const transaction = stub.pay(start.providerRef);
    const note = stub.paymentWebhook(start.providerRef, transaction);
    const expected = myfatoorahSignature(
      [
        ['Invoice.Id', start.providerRef],
        ['Invoice.Status', 'PAID'],
        ['Transaction.Status', 'SUCCESS'],
        ['Transaction.PaymentId', transaction.paymentId],
        ['Invoice.ExternalIdentifier', ORDER],
      ],
      stub.webhookSecret,
    );
    expect(note.headers['myfatoorah-signature']).toBe(expected);
    // The documented worked example: the signature is HMAC-SHA256 of this very text, base64.
    const worked = 'Invoice.Id=6409988,Invoice.Status=PAID,Transaction.Status=SUCCESS,Transaction.PaymentId=07076409988323998875,Invoice.ExternalIdentifier=asdqwd-f13sdf-fasjkz';
    expect(
      myfatoorahSignature([['Invoice.Id', '6409988'], ['Invoice.Status', 'PAID'], ['Transaction.Status', 'SUCCESS'], ['Transaction.PaymentId', '07076409988323998875'], ['Invoice.ExternalIdentifier', 'asdqwd-f13sdf-fasjkz']], 'k'),
    ).toBe(createHmac('sha256', 'k').update(worked).digest('base64'));
    expect(await provider.parseNotification(note)).toMatchObject({ kind: 'captured' });
    // A body that leaves a signed field null signs it as an empty value.
    const body = bodyOf(note);
    const data = asObject(body['Data']);
    const noExternal = { ...body, Data: { ...data, Invoice: { ...asObject(data['Invoice']), ExternalIdentifier: null } } };
    await expect(provider.parseNotification({ body: bytes(noExternal), headers: note.headers })).rejects.toThrow();
  });

  it('reads a refund MyFatoorah made as the amount given back, and ignores a cancelled one', async () => {
    const { stub, provider, start } = await started();
    stub.pay(start.providerRef);
    await provider.refund(refundOf(start.providerRef, 4_000n));
    const refundId = [...stub.invoices.get(start.providerRef)?.refunds ?? []][0]?.id ?? 0;
    const event = await provider.parseNotification(stub.refundWebhook(start.providerRef, refundId));
    expect(event).toMatchObject({ kind: 'refunded', providerRef: start.providerRef, orderId: ORDER, amountMinor: 4_000n });
    expect(event?.eventId).toBe(`refunded:${String(refundId)}`);
    expect(await provider.parseNotification(stub.refundWebhook(start.providerRef, refundId, 'CANCELED'))).toBeUndefined();
    await expect(provider.parseNotification(stub.refundWebhook(start.providerRef, refundId, 'REFUNDED', { secret: 'nope-nope-nope-nope-nope' }))).rejects.toThrow();
    await expect(provider.parseNotification(stub.refundWebhook(start.providerRef, refundId, 'REFUNDED', { unsigned: true }))).rejects.toThrow();
  });
});

describe('PAY-21: MyFatoorah — refunds and status', () => {
  it('gives back part and then the rest, each once, and the same request again does nothing more', async () => {
    const { stub, provider, start } = await started();
    stub.pay(start.providerRef);
    const first = await provider.refund(refundOf(start.providerRef, 5_000n));
    expect(first).toMatchObject({ kind: 'done' });
    expect(await provider.refund(refundOf(start.providerRef, 5_000n))).toEqual(first);
    expect(stub.refundCalls()).toBe(1);
    expect(await provider.refund(refundOf(start.providerRef, 7_345n, 5_000n))).toMatchObject({ kind: 'done' });
    expect(stub.refundCalls()).toBe(2);
    const sent = stub.requests.filter((r) => r.path === '/v2/MakeRefund').map((r) => r.json);
    expect(sent).toMatchObject([
      { KeyType: 'InvoiceId', Key: start.providerRef, Amount: 5, ExternalIdentifier: 'r-5000-0' },
      { KeyType: 'InvoiceId', Key: start.providerRef, Amount: 7.345, ExternalIdentifier: 'r-7345-5000' },
    ]);
    expect(stub.invoices.get(start.providerRef)?.refunds.map((r) => r.amount)).toEqual(['5.000', '7.345']);
  });

  it('finds a refund whose answer was lost: what MyFatoorah already gave back tells it done', async () => {
    const { stub, provider, start } = await started();
    stub.pay(start.providerRef);
    const request = refundOf(start.providerRef, 3_000n);
    // The first call reached MyFatoorah and its answer never came back: the caller asks again, and nothing more is given.
    await provider.refund(request);
    const before = stub.refundCalls();
    expect(await provider.refund(request)).toMatchObject({ kind: 'done' });
    expect(stub.refundCalls()).toBe(before);
  });

  it('refuses more than was captured, another currency than the account’s, an unpaid invoice, an invoice that is not a number, and an amount of nothing', async () => {
    const { stub, provider, start } = await started();
    expect(await provider.refund(refundOf(start.providerRef, 100n))).toMatchObject({ kind: 'refused' });
    stub.pay(start.providerRef);
    expect(await provider.refund(refundOf(start.providerRef, 12_346n))).toMatchObject({ kind: 'refused', reason: 'more than was captured' });
    expect(await provider.refund(refundOf(start.providerRef, 100n, 0n, 'SAR'))).toMatchObject({ kind: 'refused', reason: 'currency' });
    expect(await provider.refund(refundOf(start.providerRef, 100n, 0n, 'BHD'))).toMatchObject({ kind: 'refused', reason: 'currency' });
    expect(await provider.refund(refundOf(start.providerRef, 0n))).toMatchObject({ kind: 'refused' });
    expect(await provider.refund(refundOf('12; DROP', 100n))).toMatchObject({ kind: 'refused' });
    expect(await provider.refund(refundOf('99999999', 100n))).toMatchObject({ kind: 'refused' });
    expect(stub.refundCalls()).toBe(0);
    // The refusals are ours: not one of them reached MyFatoorah as a refund request.
    expect(stub.requests.filter((r) => r.path === '/v2/MakeRefund')).toEqual([]);
  });

  it('refuses, and does not throw, when MyFatoorah itself refuses the refund (the test environment answers 400 "Insufficient balance for vendor")', async () => {
    const { stub, provider, start } = await started();
    stub.pay(start.providerRef);
    stub.emptyRefundBalance();
    expect(await provider.refund(refundOf(start.providerRef, 1_000n))).toEqual({ kind: 'refused', reason: 'refused' });
    expect(stub.refundCalls()).toBe(0);
    // Nothing was given back, so the payment still stands as paid.
    expect(await provider.status(STORE, start.providerRef)).toBe('captured');
  });

  it('throws, so it is tried again, when MyFatoorah is down for a refund, and carries no key in it', async () => {
    const { stub, provider, start } = await started();
    stub.pay(start.providerRef);
    stub.failNext(1);
    const error = await provider.refund(refundOf(start.providerRef, 1_000n)).then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof Error ? error.message : '').not.toContain(stub.token);
    expect(stub.refundCalls()).toBe(0);
  });

  it('says where a payment stands: open, paid, given back; and nothing is known of an invoice nobody made', async () => {
    const { stub, provider, start } = await started();
    expect(await provider.status(STORE, 'nothing-here')).toBe('unknown');
    expect(await provider.status(STORE, '424242')).toBe('unknown');
    expect(await provider.status(STORE, start.providerRef)).toBe('pending');
    stub.decline(start.providerRef);
    expect(await provider.status(STORE, start.providerRef)).toBe('pending');
    stub.pay(start.providerRef);
    expect(await provider.status(STORE, start.providerRef)).toBe('captured');
    await provider.refund(refundOf(start.providerRef, 2_000n));
    expect(await provider.status(STORE, start.providerRef)).toBe('captured');
    await provider.refund(refundOf(start.providerRef, 10_345n, 2_000n));
    expect(await provider.status(STORE, start.providerRef)).toBe('refunded');
  });

  it('throws when MyFatoorah is down for a status, rather than saying a payment is unknown', async () => {
    const { stub, provider, start } = await started();
    stub.failNext(1);
    await expect(provider.status(STORE, start.providerRef)).rejects.toThrow();
  });
});

describe('PAY-17: MyFatoorah — checking the keys', () => {
  it('accepts a good token, rejects a wrong one, and says unreachable when MyFatoorah is down', async () => {
    const s = setup();
    expect(await myfatoorah.verify(s.runtime)).toEqual({ ok: true });
    expect(await myfatoorah.verify(myfatoorahRuntime(s.stub, { secrets: { api_token: 'SK_KWT_wrongwrongwrongwrongwrong' } }))).toEqual({ ok: false, reason: 'rejected' });
    s.stub.failNext(1);
    expect(await myfatoorah.verify(s.runtime)).toEqual({ ok: false, reason: 'unreachable' });
    expect(await myfatoorah.verify({ ...s.runtime, secrets: {} })).toEqual({ ok: false, reason: 'rejected' });
    // Checking the token moves no money: it asks about an invoice that does not exist.
    expect(s.stub.requests.every((r) => r.path === '/v2/GetPaymentStatus')).toBe(true);
  });
});
