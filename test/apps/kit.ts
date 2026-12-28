// Shared set-up for the apps tests: the payments rig (a real database, a shop with stock) with the apps framework composed on top of
// it exactly as main.ts composes it, but with the provider's servers replaced by in-memory stand-ins that speak their documented APIs.
import { randomBytes } from 'node:crypto';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import type { GuardedFetch } from '../../src/kernel/http/fetch-guard.ts';
import { createProviderCalls } from '../../src/kernel/providers/provider-calls.ts';
import { parseKeyring, type Keyring } from '../../src/kernel/secrets/index.ts';
import { composeApps, type AppsComposition } from '../../src/compose/apps.ts';
import { createPaymentsRig, type PaymentsRig } from '../payments/kit.ts';
import { moyasarStub, myfatoorahStub, paymobStub } from '../payments/stubs/gateway-kit.ts';
import type { MoyasarStub } from '../payments/stubs/moyasar-stub.ts';
import type { MyFatoorahStub } from '../payments/stubs/myfatoorah-stub.ts';
import type { PaymobStub } from '../payments/stubs/paymob-stub.ts';

export * from '../payments/kit.ts';
import { makeVariant, startCard, type Started } from '../payments/kit.ts';

export const URLS = { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' } as const;
export const MOYASAR_KEY = 'sk_test_AbCdEfGh12345678';
export const MOYASAR_TOKEN = 'whsec-test-token-0001';
export const PAYMOB_SECRET = 'egy_sk_test_0123456789abcdef';
export const PAYMOB_HMAC = 'ABCDEF0123456789ABCDEF0123456789';
export const MYFATOORAH_TOKEN = 'mf-test-token-for-the-stub-only'; // gitleaks:allow (not a real key)
export const MYFATOORAH_SECRET = 'mf-rig-webhook-secret-0123456789';

export interface AppsRig extends PaymentsRig {
  readonly composition: AppsComposition;
  readonly keyring: Keyring;
  readonly moyasar: MoyasarStub;
  readonly paymob: PaymobStub;
  readonly myfatoorah: MyFatoorahStub;
  /** The merchant of the shop, with every scope. */
  readonly merchant: Actor;
}

const KEY_ONE = randomBytes(32).toString('base64');
const KEY_TWO = randomBytes(32).toString('base64');

/** The keys of a program: `k1` only, `k2` only, or both with the one named active (a rotation in progress). */
export function ringOf(which: 'k1' | 'k2' | 'both-k2-active'): Keyring {
  if (which === 'k1') return parseKeyring(`k1:${KEY_ONE}`, 'k1');
  if (which === 'k2') return parseKeyring(`k2:${KEY_TWO}`, 'k2');
  return parseKeyring(`k1:${KEY_ONE},k2:${KEY_TWO}`, 'k2');
}

/** One fetch for both stand-ins: a request goes to the one that owns its host. */
function routed(moyasar: MoyasarStub, paymob: PaymobStub, myfatoorah: MyFatoorahStub, graph?: GuardedFetch): GuardedFetch {
  return (url, options) => {
    const host = new URL(url).hostname;
    if (graph !== undefined && host === 'graph.facebook.com') return graph(url, options);
    if (host === 'api.moyasar.com') return moyasar.fetch(url, options);
    return host.endsWith('.myfatoorah.com') ? myfatoorah.fetch(url, options) : paymob.fetch(url, options);
  };
}

function composeWith(rig: PaymentsRig, keyring: Keyring, moyasar: MoyasarStub, paymob: PaymobStub, myfatoorah: MyFatoorahStub, graph?: GuardedFetch): AppsComposition {
  return composeApps({ db: rig.catalog.stores.td.db, clock: rig.catalog.stores.clock, urls: URLS, providers: createProviderCalls(), keyring, fetch: routed(moyasar, paymob, myfatoorah, graph) });
}

/** The same apps on the same database under another keyring: what a program started after a key rotation sees. */
export function composeAgain(rig: AppsRig, keyring: Keyring): AppsComposition {
  const again = composeWith(rig, keyring, rig.moyasar, rig.paymob, rig.myfatoorah);
  again.bindPayments(rig.payments);
  return again;
}

/** `production`: only the providers a real program has (cash and transfer), so a card is payable only through an installed gateway. */
export async function createAppsRig(options: { holdMinutes?: number; production?: boolean; graph?: GuardedFetch } = {}): Promise<AppsRig> {
  const keyring = ringOf('k1');
  // The payments rig needs the composition's providers, and the composition needs the rig's database: build the rig first with
  // late-bound handles, then compose.
  let composition: AppsComposition | undefined;
  const late = (): AppsComposition => {
    if (composition === undefined) throw new Error('not composed yet');
    return composition;
  };
  const rig = await createPaymentsRig({
    ...(options.production === true ? { providers: 'builtin' as const } : {}),
    ...(options.holdMinutes === undefined ? {} : { holdMinutes: options.holdMinutes }),
    storeProviders: { providerFor: (storeId, method, purpose) => late().storeProviders.providerFor(storeId, method, purpose) },
    inbound: (storeId, method, raw) => late().inbound(storeId, method, raw),
  });
  const moyasar = moyasarStub(MOYASAR_KEY, MOYASAR_TOKEN, () => rig.catalog.stores.clock.now());
  const paymob = paymobStub(PAYMOB_SECRET, PAYMOB_HMAC, () => rig.catalog.stores.clock.now());
  const myfatoorah = myfatoorahStub(MYFATOORAH_TOKEN, MYFATOORAH_SECRET, 'KWD', () => rig.catalog.stores.clock.now());
  composition = composeWith(rig, keyring, moyasar, paymob, myfatoorah, options.graph);
  composition.bindPayments(rig.payments);
  const merchant: Actor = { kind: 'staff', id: rig.shop.owner.id, storeId: rig.shop.storeId, scopes: new Set(OWNER_SCOPES) };
  return Object.assign(rig, { composition, keyring, moyasar, paymob, myfatoorah, merchant });
}

/** The code of the refusal a call ends in, or `no refusal`. */
export async function refusal(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  return 'no refusal';
}

export const MOYASAR_FIELDS = { secret_key: MOYASAR_KEY, webhook_secret: MOYASAR_TOKEN } as const;
export const PAYMOB_FIELDS = { secret_key: PAYMOB_SECRET, hmac_secret: PAYMOB_HMAC, public_key: 'egy_pk_test_0123456789abcdef', card_integration_id: '4000001' } as const;

export const MYFATOORAH_FIELDS = { api_token: MYFATOORAH_TOKEN, webhook_secret: MYFATOORAH_SECRET, environment: 'test', region: 'kw' } as const;

/** Install, set the keys and enable an app for the shop of the rig. */
export async function enableGateway(rig: AppsRig, appId: 'moyasar' | 'paymob' | 'myfatoorah'): Promise<void> {
  const apps = rig.composition.apps;
  await apps.install(rig.merchant, appId);
  await apps.configure(rig.merchant, appId, appId === 'moyasar' ? MOYASAR_FIELDS : appId === 'paymob' ? PAYMOB_FIELDS : MYFATOORAH_FIELDS);
  await apps.enable(rig.merchant, appId);
}

export async function installState(rig: AppsRig, appId: string): Promise<string | undefined> {
  const r = await rig.admin.query<{ state: string }>('SELECT state FROM app_installs WHERE store_id = $1 AND app_id = $2', [rig.shop.storeId, appId]);
  return r.rows[0]?.state;
}

export async function appAudit(rig: AppsRig): Promise<string[]> {
  const r = await rig.admin.query<{ action: string }>("SELECT action FROM audit_log WHERE store_id = $1 AND entity_type = 'app_install' ORDER BY created_at, id", [rig.shop.storeId]);
  return r.rows.map((row) => row.action);
}

/** The shopper pays on Moyasar's page; its server sends the webhook to the one entry; the worker does the work. */
export async function payOnMoyasar(rig: AppsRig, invoiceId: string): Promise<void> {
  const payment = rig.moyasar.pay(invoiceId);
  const { body, headers } = rig.moyasar.webhook('payment_paid', payment.id);
  await rig.composition.apps.receive({ storeId: rig.shop.storeId, appId: 'moyasar', body, headers });
  await rig.composition.apps.runDue();
}

export async function startMoyasarCard(rig: AppsRig, variantId: string, quantity = 1): Promise<Started> {
  return startCard(rig, { variantId, quantity });
}

/** A card order of `quantity` units paid on Moyasar and made by the worker; returns it with its first line. */
export async function paidOnMoyasar(rig: AppsRig, quantity = 3): Promise<{ started: Started; lineId: string }> {
  const started = await startMoyasarCard(rig, await makeVariant(rig, { stock: 20 }), quantity);
  await payOnMoyasar(rig, started.providerRef);
  const order = await rig.orders.getOrder(rig.owner, started.orderId);
  return { started, lineId: order.lines[0]?.id ?? '' };
}
