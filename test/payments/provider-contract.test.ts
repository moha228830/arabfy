// PAY-6: one suite every provider passes, the built-in ones, the fake and the real gateways of m20 alike (the fake may not be
// easier to satisfy than they are). Start, the notification, the refund and the question of status are asked of each; what a
// provider that takes no money online answers differently is said by its `online` flag, not by a second suite.
//
// Each online provider brings a `Harness`: the way ITS server tells us about a payment (a signed notification, a forged one,
// one signed but not understood). The provider itself is asked only through the contract of the module.
import { describe, expect, it } from 'vitest';
import { isPaymentMethod } from '../../src/modules/orders/index.ts';
import type { IncomingNotification, PaymentProvider, PaymentRequest } from '../../src/modules/payments/index.ts';
import { cashOnDeliveryProvider, manualTransferProvider } from '../../src/modules/payments/infra/builtin-providers.ts';
import { createFakeCardProvider } from '../../src/modules/payments/infra/fake-card-provider.ts';
import { moyasar, moyasarRuntime, moyasarStub, myfatoorah, myfatoorahRuntime, myfatoorahStub, paymob, paymobRuntime, paymobStub } from './stubs/gateway-kit.ts';

interface Started {
  readonly providerRef: string;
}

/** What the test says happened to a payment; the harness makes the provider's server say it. */
interface Happening {
  readonly started: Started;
  readonly orderId: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly eventId: string;
}

interface Harness {
  readonly provider: PaymentProvider;
  readonly currency: string;
  /** What a provider that was not paid yet answers when asked about a payment it just started. */
  readonly freshStatus: 'pending' | 'unknown';
  captured(what: Happening): IncomingNotification;
  failed(what: Happening): IncomingNotification;
  /** Signed by the provider's own secret, but about something this program does not read. */
  unrecognised(): IncomingNotification;
  /** What a forger sends: the body of a real event with a signature that is not the provider's. */
  forged(what: Happening): IncomingNotification;
}

interface Case {
  readonly name: string;
  readonly make: () => Harness | PaymentProvider;
  /** Takes the money through a server of its own: starts a payment online and hears about it. */
  readonly online: boolean;
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const fakeBody = (what: Happening, type: 'captured' | 'failed') =>
    type === 'captured'
      ? ({ type, eventId: what.eventId, providerRef: what.started.providerRef, orderId: what.orderId, amountMinor: what.amountMinor.toString(), currency: what.currency } as const)
      : ({ type, eventId: what.eventId, providerRef: what.started.providerRef, orderId: what.orderId, reason: 'declined' } as const);

function fakeHarness(): Harness {
  const fake = createFakeCardProvider();
  return {
    provider: fake,
    currency: 'SAR',
    freshStatus: 'pending',
    captured: (what) => fake.notification(fakeBody(what, 'captured')),
    failed: (what) => fake.notification(fakeBody(what, 'failed')),
    unrecognised: () => ({ body: bytes('{"type":"unheard"}'), headers: fake.signText('{"type":"unheard"}') }),
    forged: (what) => fake.forged(fakeBody(what, 'captured')),
  };
}

function moyasarHarness(): Harness {
  const stub = moyasarStub();
  const runtime = moyasarRuntime(stub);
  const provider = moyasar.create(runtime);
  const settle = (what: Happening, kind: 'pay' | 'decline'): string => (kind === 'pay' ? stub.pay(what.started.providerRef) : stub.decline(what.started.providerRef)).id;
  return {
    provider,
    currency: 'SAR',
    freshStatus: 'pending',
    captured: (what) => stub.webhook('payment_paid', settle(what, 'pay')),
    failed: (what) => stub.webhook('payment_failed', settle(what, 'decline')),
    unrecognised: () => stub.webhook('payment_authorized', 'whatever'),
    forged: (what) => stub.webhook('payment_paid', settle(what, 'pay'), { token: 'not-the-merchants-token' }),
  };
}

const order = (what: Happening): number => Number(what.started.providerRef);

function paymobHarness(): Harness {
  const stub = paymobStub();
  const provider = paymob.create(paymobRuntime(stub));
  return {
    provider,
    currency: 'EGP',
    // Paymob has no way to ask about an order nobody paid yet: it is unknown to it, as is one that never existed.
    freshStatus: 'unknown',
    captured: (what) => stub.callback(stub.pay(order(what))),
    failed: (what) => stub.callback(stub.decline(order(what))),
    unrecognised: () => {
      const note = stub.callback({ ...stub.pay([...stub.orders.keys()][0] ?? 0), is_voided: true });
      return note;
    },
    forged: (what) => stub.callback(stub.pay(order(what)), { hmac: 'f'.repeat(128) }),
  };
}

function myfatoorahHarness(): Harness {
  const stub = myfatoorahStub();
  const provider = myfatoorah.create(myfatoorahRuntime(stub));
  const paid = (what: Happening, settle: 'pay' | 'decline') => (settle === 'pay' ? stub.pay(what.started.providerRef) : stub.decline(what.started.providerRef));
  return {
    provider,
    currency: 'KWD',
    // An invoice nobody paid yet is open for MyFatoorah; one that never existed is unknown to it.
    freshStatus: 'pending',
    captured: (what) => stub.paymentWebhook(what.started.providerRef, paid(what, 'pay')),
    failed: (what) => stub.paymentWebhook(what.started.providerRef, paid(what, 'decline')),
    unrecognised: () => stub.otherWebhook(),
    forged: (what) => stub.paymentWebhook(what.started.providerRef, paid(what, 'pay'), { signature: 'Zm9yZ2VkLXNpZ25hdHVyZQ==' }),
  };
}

const CASES: readonly Case[] = [
  { name: 'cash on delivery', make: () => cashOnDeliveryProvider, online: false },
  { name: 'manual transfer', make: () => manualTransferProvider, online: false },
  { name: 'the fake card provider', make: fakeHarness, online: true },
  { name: 'Moyasar (against its documented API)', make: moyasarHarness, online: true },
  { name: 'Paymob (against its documented API)', make: paymobHarness, online: true },
  { name: 'MyFatoorah (against its documented API)', make: myfatoorahHarness, online: true },
];

const REQUEST: PaymentRequest = {
  storeId: '11111111-1111-4111-8111-111111111111',
  orderId: '22222222-2222-4222-8222-222222222222',
  amountMinor: 12_500n,
  currency: 'SAR',
  returnUrl: 'https://checkout.example.test/back',
  idempotencyKey: 'form-1',
};

const requestOf = (h: Harness): PaymentRequest => ({ ...REQUEST, currency: h.currency });

function harnessOf(made: Harness | PaymentProvider): Harness {
  if ('captured' in made) return made;
  throw new Error('an online provider has its harness');
}

describe.each(CASES)('PAY-6: $name', ({ make, online }) => {
  const providerOf = (): PaymentProvider => {
    const made = make();
    return 'captured' in made ? made.provider : made;
  };

  it('names the method it takes', () => {
    expect(isPaymentMethod(providerOf().method)).toBe(true);
  });

  it('starts a payment: nothing to do when the money is collected by hand, a redirect with its reference when it is online', async () => {
    const made = make();
    const provider = 'captured' in made ? made.provider : made;
    const request = 'captured' in made ? requestOf(made) : REQUEST;
    const started = await provider.start(request);
    if (!online) {
      expect(started).toEqual({ kind: 'offline' });
      return;
    }
    expect(started.kind).toBe('redirect');
    if (started.kind !== 'redirect') return;
    expect(started.url).toMatch(/^https:\/\//u);
    expect(started.providerRef.length).toBeGreaterThan(0);
    // Another attempt (another key) is another payment. (The same form again is never asked of a provider twice: the hold keeps the page.)
    const second = await provider.start({ ...request, idempotencyKey: 'form-2' });
    expect(second).not.toEqual(started);
  });

  it('answers a notification it does not recognise with nothing, and one with a bad signature by refusing', async () => {
    const made = make();
    const garbage = { body: bytes('{"hello":"world"}'), headers: {} };
    if (!online) {
      expect(await providerOf().parseNotification(garbage)).toBeUndefined();
      return;
    }
    const h = harnessOf(made);
    await expect(h.provider.parseNotification(garbage)).rejects.toThrow();
    const started = await h.provider.start(requestOf(h));
    if (started.kind !== 'redirect') throw new Error('not online');
    const what: Happening = { started, orderId: REQUEST.orderId, amountMinor: 12_500n, currency: h.currency, eventId: 'e1' };
    await expect(h.provider.parseNotification(h.forged(what))).rejects.toThrow();
    // Signed, but not something it knows.
    expect(await h.provider.parseNotification(h.unrecognised())).toBeUndefined();
  });

  it('reads a signed notification into the event it describes', async () => {
    if (!online) return;
    const h = harnessOf(make());
    const started = await h.provider.start(requestOf(h));
    if (started.kind !== 'redirect') throw new Error('not online');
    const what: Happening = { started, orderId: REQUEST.orderId, amountMinor: 12_500n, currency: h.currency, eventId: 'e1' };
    const paid = await h.provider.parseNotification(h.captured(what));
    expect(paid).toMatchObject({ kind: 'captured', providerRef: started.providerRef, orderId: REQUEST.orderId, amountMinor: 12_500n, currency: h.currency });
    expect(typeof paid?.eventId).toBe('string');
    expect(paid?.eventId.length).toBeGreaterThan(0);
    const declined = await h.provider.parseNotification(h.failed({ ...what, eventId: 'e2' }));
    expect(declined).toMatchObject({ kind: 'failed', providerRef: started.providerRef, orderId: REQUEST.orderId });
  });

  it('gives money back: by hand when it is not online; once per key, never more than was captured, when it is', async () => {
    const made = make();
    const refund = { storeId: REQUEST.storeId, orderId: REQUEST.orderId, providerRef: 'whatever', amountMinor: 5000n, currency: 'SAR', idempotencyKey: 'r1', refundedBeforeMinor: 0n };
    if (!online) {
      expect(await providerOf().refund(refund)).toEqual({ kind: 'offline' });
      return;
    }
    const h = harnessOf(made);
    const base = { ...refund, currency: h.currency };
    expect((await h.provider.refund(base)).kind).toBe('refused');
    const started = await h.provider.start(requestOf(h));
    if (started.kind !== 'redirect') throw new Error('not online');
    // Before it is paid there is nothing to give back.
    expect((await h.provider.refund({ ...base, providerRef: started.providerRef })).kind).toBe('refused');
    await h.provider.parseNotification(h.captured({ started, orderId: REQUEST.orderId, amountMinor: 12_500n, currency: h.currency, eventId: 'e1' }));
    const real = { ...base, providerRef: started.providerRef };
    const done = await h.provider.refund(real);
    expect(done.kind).toBe('done');
    // The same refund asked again (its answer was lost) gives nothing a second time and says the same.
    expect(await h.provider.refund(real)).toEqual(done);
    expect((await h.provider.refund({ ...real, idempotencyKey: 'r2', amountMinor: 7501n, refundedBeforeMinor: 5000n })).kind).toBe('refused');
    expect((await h.provider.refund({ ...real, idempotencyKey: 'r3', amountMinor: 7500n, refundedBeforeMinor: 5000n })).kind).toBe('done');
    expect((await h.provider.refund({ ...real, idempotencyKey: 'r4', amountMinor: 1n, refundedBeforeMinor: 12_500n })).kind).toBe('refused');
  });

  it('says where a payment stands', async () => {
    const made = make();
    if (!online) {
      expect(await providerOf().status(REQUEST.storeId, 'anything')).toBe('unknown');
      return;
    }
    const h = harnessOf(made);
    expect(await h.provider.status(REQUEST.storeId, 'nothing-here')).toBe('unknown');
    const started = await h.provider.start(requestOf(h));
    if (started.kind !== 'redirect') throw new Error('not online');
    expect(await h.provider.status(REQUEST.storeId, started.providerRef)).toBe(h.freshStatus);
    await h.provider.parseNotification(h.captured({ started, orderId: REQUEST.orderId, amountMinor: 12_500n, currency: h.currency, eventId: 'e1' }));
    expect(await h.provider.status(REQUEST.storeId, started.providerRef)).toBe('captured');
  });
});
