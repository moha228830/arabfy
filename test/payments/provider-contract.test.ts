// PAY-6: one suite every provider passes, the built-in ones and the fake alike (the same promise for the real
// gateways of m20: the fake may not be easier to satisfy than they are). Start, the notification, the refund and the
// question of status are asked of each; what a provider that takes no money online answers differently is said by its
// `online` flag, not by a second suite.
import { describe, expect, it } from 'vitest';
import { isPaymentMethod } from '../../src/modules/orders/index.ts';
import type { PaymentProvider, PaymentRequest } from '../../src/modules/payments/index.ts';
import { cashOnDeliveryProvider, manualTransferProvider } from '../../src/modules/payments/infra/builtin-providers.ts';
import { createFakeCardProvider, type FakeCardProvider } from '../../src/modules/payments/infra/fake-card-provider.ts';

interface Made {
  readonly provider: PaymentProvider;
  /** The same provider, with what only the fake can do (signing a notification), when it takes money online. */
  readonly fake: FakeCardProvider | undefined;
}

interface Case {
  readonly name: string;
  readonly make: () => Made;
  /** Takes the money through a server of its own: starts a payment online and hears about it. */
  readonly online: boolean;
}

const offlineOnly = (provider: PaymentProvider) => (): Made => ({ provider, fake: undefined });
const CASES: readonly Case[] = [
  { name: 'cash on delivery', make: offlineOnly(cashOnDeliveryProvider), online: false },
  { name: 'manual transfer', make: offlineOnly(manualTransferProvider), online: false },
  {
    name: 'the fake card provider',
    make: () => {
      const fake = createFakeCardProvider();
      return { provider: fake, fake };
    },
    online: true,
  },
];

const REQUEST: PaymentRequest = {
  storeId: '11111111-1111-4111-8111-111111111111',
  orderId: '22222222-2222-4222-8222-222222222222',
  amountMinor: 12_500n,
  currency: 'SAR',
  returnUrl: 'https://checkout.example.test/back',
  idempotencyKey: 'form-1',
};

function signer(fake: FakeCardProvider | undefined): FakeCardProvider {
  if (fake === undefined) throw new Error('an online provider has its fake');
  return fake;
}
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe.each(CASES)('PAY-6: $name', ({ make, online }) => {
  it('names the method it takes', () => {
    expect(isPaymentMethod(make().provider.method)).toBe(true);
  });

  it('starts a payment: nothing to do when the money is collected by hand, a redirect with its reference when it is online', async () => {
    const { provider } = make();
    const started = await provider.start(REQUEST);
    if (!online) {
      expect(started).toEqual({ kind: 'offline' });
      return;
    }
    expect(started.kind).toBe('redirect');
    if (started.kind !== 'redirect') return;
    expect(started.url).toMatch(/^https:\/\//u);
    expect(started.providerRef.length).toBeGreaterThan(0);
    // The same key is the same payment; another key is another.
    expect(await provider.start(REQUEST)).toEqual(started);
    const second = await provider.start({ ...REQUEST, idempotencyKey: 'form-2' });
    expect(second).not.toEqual(started);
  });

  it('answers a notification it does not recognise with nothing, and one with a bad signature by refusing', async () => {
    const { provider, fake } = make();
    const garbage = { body: bytes('{"hello":"world"}'), headers: {} };
    if (!online) {
      expect(await provider.parseNotification(garbage)).toBeUndefined();
      return;
    }
    await expect(provider.parseNotification(garbage)).rejects.toThrow();
    const signing = signer(fake);
    const forged = signing.forged({ type: 'captured', eventId: 'e1', providerRef: 'r', orderId: REQUEST.orderId, amountMinor: '1', currency: 'SAR' });
    await expect(provider.parseNotification(forged)).rejects.toThrow();
    // Signed, but not something it knows.
    const text = '{"type":"unheard"}';
    expect(await provider.parseNotification({ body: bytes(text), headers: signing.signText(text) })).toBeUndefined();
  });

  it('reads a signed notification into the event it describes', async () => {
    if (!online) return;
    const { provider, fake } = make();
    const signing = signer(fake);
    const started = await provider.start(REQUEST);
    if (started.kind !== 'redirect') throw new Error('not online');
    const paid = await provider.parseNotification(
      signing.notification({ type: 'captured', eventId: 'e1', providerRef: started.providerRef, orderId: REQUEST.orderId, amountMinor: '12500', currency: 'SAR' }),
    );
    expect(paid).toEqual({ kind: 'captured', eventId: 'e1', providerRef: started.providerRef, orderId: REQUEST.orderId, amountMinor: 12_500n, currency: 'SAR' });
    const declined = await provider.parseNotification(signing.notification({ type: 'failed', eventId: 'e2', providerRef: started.providerRef, orderId: REQUEST.orderId, reason: 'declined' }));
    expect(declined).toEqual({ kind: 'failed', eventId: 'e2', providerRef: started.providerRef, orderId: REQUEST.orderId, reason: 'declined' });
  });

  it('gives money back: by hand when it is not online; once per key, never more than was captured, when it is', async () => {
    const { provider, fake } = make();
    const refund = { storeId: REQUEST.storeId, orderId: REQUEST.orderId, providerRef: 'whatever', amountMinor: 5000n, currency: 'SAR', idempotencyKey: 'r1' };
    if (!online) {
      expect(await provider.refund(refund)).toEqual({ kind: 'offline' });
      return;
    }
    expect((await provider.refund(refund)).kind).toBe('refused');
    const started = await provider.start(REQUEST);
    if (started.kind !== 'redirect') throw new Error('not online');
    await provider.parseNotification(
      signer(fake).notification({ type: 'captured', eventId: 'e1', providerRef: started.providerRef, orderId: REQUEST.orderId, amountMinor: '12500', currency: 'SAR' }),
    );
    const real = { ...refund, providerRef: started.providerRef };
    const done = await provider.refund(real);
    expect(done.kind).toBe('done');
    expect(await provider.refund(real)).toEqual(done);
    expect((await provider.refund({ ...real, idempotencyKey: 'r2', amountMinor: 7501n })).kind).toBe('refused');
    expect((await provider.refund({ ...real, idempotencyKey: 'r3', amountMinor: 7500n })).kind).toBe('done');
    expect((await provider.refund({ ...real, idempotencyKey: 'r4', amountMinor: 1n })).kind).toBe('refused');
  });

  it('says where a payment stands', async () => {
    const { provider, fake } = make();
    if (!online) {
      expect(await provider.status(REQUEST.storeId, 'anything')).toBe('unknown');
      return;
    }
    expect(await provider.status(REQUEST.storeId, 'nothing-here')).toBe('unknown');
    const started = await provider.start(REQUEST);
    if (started.kind !== 'redirect') throw new Error('not online');
    expect(await provider.status(REQUEST.storeId, started.providerRef)).toBe('pending');
    await provider.parseNotification(
      signer(fake).notification({ type: 'captured', eventId: 'e1', providerRef: started.providerRef, orderId: REQUEST.orderId, amountMinor: '12500', currency: 'SAR' }),
    );
    expect(await provider.status(REQUEST.storeId, started.providerRef)).toBe('captured');
  });
});
