// Shared set-up for the e-invoicing tests: part A's real stack (the tax kit: stores, catalog, checkout, orders, tax on Postgres), with the
// apps framework and the e-invoicing module composed on top exactly as main.ts composes them, ZATCA's gateway replaced by an in-memory
// one that speaks its documented API (it checks the hash and the signature of every document it is sent), and the merchant's routes over HTTP.
import { randomBytes } from 'node:crypto';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { createProviderCalls } from '../../src/kernel/providers/provider-calls.ts';
import { parseKeyring } from '../../src/kernel/secrets/index.ts';
import { composeApps, type AppsComposition } from '../../src/compose/apps.ts';
import { composeTax } from '../../src/compose/tax.ts';
import { identityRoutes } from '../../src/modules/identity/http/account-routes.ts';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { storeRoutes } from '../../src/modules/stores/http/store-routes.ts';
import { APPS_MESSAGES } from '../../src/modules/apps/http/messages.ts';
import { createPlansService } from '../../src/modules/plans/index.ts';
import { createPostgresPlans } from '../../src/modules/plans/infra/postgres-plans.ts';
import type { EinvoiceService, UnitDetails } from '../../src/modules/einvoice/index.ts';
import { admin as adminPrincipal } from '../stores/kit.ts';
import { createTaxKit, type OrderOptions, type ShopOptions, type TaxKit, type TaxShop } from '../tax/kit.ts';
import { fakeZatca, ZATCA_TEST_OTP, type FakeZatca } from './fake-zatca.ts';
import { UNIT } from './fixtures.ts';
import { messagesOf, routesOf } from '../../src/compose/feature.ts';

export { ZATCA_TEST_OTP };

export interface ZatcaKit extends TaxKit {
  readonly composition: AppsComposition;
  readonly einvoice: EinvoiceService;
  readonly zatca: FakeZatca;
  /** The routes of the apps and the e-invoicing module, over HTTP, on the real identity. */
  readonly api: HttpServer;
  /** The value `ZATCA_TEST_OTP` is the one-time password the fake gateway accepts. */
  details(environment?: UnitDetails['environment']): UnitDetails;
  /** A Saudi store registered for tax on the growth plan (the first plan has no tax invoice app). */
  saudiShop(options?: ShopOptions): Promise<TaxShop>;
  /** The four steps of the onboarding, to an active unit. */
  onboard(shop: TaxShop): Promise<void>;
  /** A paid order and its invoice's id and number. */
  invoice(shop: TaxShop, options?: OrderOptions): Promise<{ readonly orderId: string; readonly invoiceId: string; readonly number: string }>;
  /** One partial refund of the order's first line: the note's id. */
  refundOne(shop: TaxShop, orderId: string): Promise<string>;
  /** One request to the e-invoicing or apps routes as the shop's owner (or as `token`). */
  call(shop: TaxShop, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: object, token?: string | null): ReturnType<TaxKit['panel']>;
  advance(ms: number): void;
}

export async function createZatcaKit(): Promise<ZatcaKit> {
  const tax = await createTaxKit();
  const td = tax.http.h.td;
  const clock = tax.http.h.clock;
  const zatca = fakeZatca();
  const composition = composeApps({
    db: td.db,
    clock,
    urls: { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' },
    providers: createProviderCalls(),
    keyring: parseKeyring(`k1:${randomBytes(32).toString('base64')}`, 'k1'),
    fetch: zatca.fetch,
  });
  const m24 = composeTax({ db: td.db, clock, apps: composition });
  if (m24.einvoice === undefined) throw new Error('the e-invoicing module is composed');
  const einvoice = m24.einvoice;
  const plans = createPlansService({ repository: createPostgresPlans(td.db), clock });
  const api = createHttpServer({
    authenticator: tax.http.h.identity.authenticator,
    storeActors: tax.http.stores,
    audit: createPostgresAudit({ db: td.db, clock }),
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, APPS_MESSAGES, ...messagesOf(m24.features))),
  });
  await api.register(identityRoutes({ identity: tax.http.h.identity }));
  await api.register(storeRoutes({ stores: tax.http.stores }));
  for (const plugin of [...composition.plugins, ...routesOf(m24.features)]) await api.register(plugin);
  await api.ready();

  const kit: ZatcaKit = {
    ...tax,
    composition,
    einvoice,
    zatca,
    api,
    details: (environment = 'sandbox') => ({ ...UNIT, environment }),
    async saudiShop(options = {}) {
      const shop = await tax.newShop({ currency: 'SAR', registered: true, ...options });
      await plans.changePlan(adminPrincipal(), { accountId: shop.merchant.owner.accountId, plan: 'growth' });
      return shop;
    },
    async onboard(shop) {
      const actor = shop.merchant.actor;
      await einvoice.saveDetails(actor, kit.details());
      await einvoice.requestCsid(actor, ZATCA_TEST_OTP);
      await einvoice.runChecks(actor);
      await einvoice.activate(actor);
    },
    async invoice(shop, options = {}) {
      const placed = await tax.place(shop, options);
      await tax.pay(shop, placed.orderId);
      const row = await tax.row<{ id: string; number: string }>('SELECT id, number FROM invoices WHERE order_id = $1', [placed.orderId]);
      if (row === undefined) throw new Error('an invoice is issued when the order is paid');
      return { orderId: placed.orderId, invoiceId: row.id, number: row.number };
    },
    async refundOne(shop, orderId) {
      const order = await tax.orders.getOrder(shop.merchant.actor, orderId);
      await tax.orders.refundOrder(shop.merchant.actor, orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }], reason: 'damaged' });
      const note = await tax.row<{ id: string }>('SELECT id FROM credit_notes WHERE order_id = $1 ORDER BY number DESC LIMIT 1', [orderId]);
      if (note === undefined) throw new Error('a refund writes a credit note');
      return note.id;
    },
    async call(shop, method, url, body, token) {
      const bearer = token === undefined ? shop.merchant.owner.sessionToken : token;
      const response = await api.app.inject({ method, url, headers: bearer === null ? {} : { authorization: `Bearer ${bearer}` }, ...(body === undefined ? {} : { payload: body }) });
      await new Promise((resolve) => setImmediate(resolve));
      const text = response.body;
      return { status: response.statusCode, body: text.startsWith('{') || text.startsWith('[') ? (JSON.parse(text) as unknown) : text === '' ? undefined : text, headers: response.headers };
    },
    advance: (ms) => clock.advance(ms),
    async close() {
      await api.close();
      await tax.close();
    },
  };
  return kit;
}

/** The code of the refusal a call ends in, or `no refusal`. */
export async function codeOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') return error.code;
    throw error;
  }
  return 'no refusal';
}
