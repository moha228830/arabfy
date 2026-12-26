// A real payment in a gateway's TEST mode, by hand (spec 18.4, PAY-11 and PAY-12): the one check the stand-in servers of the
// tests cannot give: that the app speaks the provider's real, current API. NOT run by any test, gate or CI job: it calls a real
// provider, so it runs only when a person runs it, with the sandbox keys of their own test account in the environment.
//
//   MOYASAR_TEST_SECRET_KEY=sk_test_...  node tools/gateways/smoke.ts moyasar
//   PAYMOB_TEST_SECRET_KEY=egy_sk_test_...  PAYMOB_TEST_PUBLIC_KEY=egy_pk_test_...  PAYMOB_TEST_CARD_INTEGRATION_ID=123456  node tools/gateways/smoke.ts paymob
//
// It refuses a key that is not a test key. It checks the keys, starts a payment of a few minor units, prints the hosted page to pay on
// with the provider's test card, waits for the payment to show as paid (it asks the provider; no notification address is needed),
// gives back part of it and then asks where the payment stands. Nothing is read from a file and no key is printed.
import { randomUUID } from 'node:crypto';
import { createGuardedFetch } from '../../src/kernel/http/fetch-guard.ts';
import { createAppHttp } from '../../src/kernel/providers/app-http.ts';
import { createProviderCalls } from '../../src/kernel/providers/provider-calls.ts';
import type { AppRuntime } from '../../src/modules/apps/index.ts';
import { moyasar } from '../../src/apps/moyasar/moyasar.ts';
import { paymob } from '../../src/apps/paymob/paymob.ts';
import type { PaymentApp } from '../../src/apps/types.ts';

const WAIT_MS = 10 * 60 * 1000;
const POLL_MS = 5000;

function need(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    console.error(`missing ${name}: see the top of tools/gateways/smoke.ts`);
    process.exit(2);
  }
  return value;
}

function runtimeFor(app: PaymentApp, which: string): { runtime: AppRuntime; currency: string } {
  const calls = createProviderCalls();
  const http = createAppHttp({ fetch: createGuardedFetch(), calls }, app.manifest.id, app.manifest.hosts);
  const storeId = randomUUID();
  const base = { storeId, appId: app.manifest.id, http, now: () => new Date(), notifyUrl: `https://example.invalid/v1/apps/${storeId}/${app.manifest.id}/notify` };
  if (which === 'moyasar') {
    const key = need('MOYASAR_TEST_SECRET_KEY');
    if (!key.startsWith('sk_test_')) throw new Error('refusing a key that is not a Moyasar test key');
    return { runtime: { ...base, settings: {}, secrets: { secret_key: key, webhook_secret: 'smoke-test-token-not-used' } }, currency: 'SAR' };
  }
  const key = need('PAYMOB_TEST_SECRET_KEY');
  if (!key.includes('_test_')) throw new Error('refusing a key that is not a Paymob test key');
  return {
    runtime: { ...base, settings: { public_key: need('PAYMOB_TEST_PUBLIC_KEY'), card_integration_id: need('PAYMOB_TEST_CARD_INTEGRATION_ID'), wallet_integration_id: '' }, secrets: { secret_key: key, hmac_secret: 'smoke-hmac-not-used' } },
    currency: 'EGP',
  };
}

const which = process.argv[2];
if (which !== 'moyasar' && which !== 'paymob') {
  console.error('usage: node tools/gateways/smoke.ts moyasar|paymob');
  process.exit(2);
}
const app = which === 'moyasar' ? moyasar : paymob;
const { runtime, currency } = runtimeFor(app, which);
const provider = app.create(runtime);

const verified = await app.verify(runtime);
console.log(`keys: ${verified.ok ? 'accepted' : `not accepted (${verified.reason})`}`);
if (!verified.ok) process.exit(1);

const orderId = randomUUID();
const started = await provider.start({ storeId: runtime.storeId, orderId, amountMinor: 1000n, currency, returnUrl: 'https://example.invalid/back', idempotencyKey: randomUUID() });
if (started.kind !== 'redirect') throw new Error('the gateway did not ask for a redirect');
console.log(`pay here with the provider's TEST card: ${started.url}`);

const deadline = Date.now() + WAIT_MS;
let state = await provider.status(runtime.storeId, started.providerRef);
while (state !== 'captured' && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  state = await provider.status(runtime.storeId, started.providerRef);
}
console.log(`status: ${state}`);
if (state !== 'captured') process.exit(1);

const refund = await provider.refund({ storeId: runtime.storeId, orderId, providerRef: started.providerRef, amountMinor: 400n, currency, idempotencyKey: randomUUID(), refundedBeforeMinor: 0n });
console.log(`partial refund: ${refund.kind}${refund.kind === 'refused' ? ` (${refund.reason})` : ''}`);
console.log(`status after: ${await provider.status(runtime.storeId, started.providerRef)}`);
process.exit(refund.kind === 'done' ? 0 : 1);
