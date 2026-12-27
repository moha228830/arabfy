// ZTC-15: the one test that goes to ZATCA's own developer-portal SANDBOX (never simulation, never production), with the sandbox's published
// dummy one-time password. It is opt-in: it runs only with ZATCA_SANDBOX=1, because it needs the Internet and a sandbox that is up.
// It onboards a store through the real app (a key, a request, the compliance and production certificates), sends an invoice, a credit
// note and a debit note through the compliance check, and reports an invoice and a credit note. It prints ZATCA's answers without any
// token or secret.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGuardedFetch } from '../../src/kernel/http/fetch-guard.ts';
import { createProviderCalls } from '../../src/kernel/providers/provider-calls.ts';
import { composeApps } from '../../src/compose/apps.ts';
import { composeM24 } from '../../src/compose/m24.ts';
import { parseKeyring } from '../../src/kernel/secrets/index.ts';
import { randomBytes } from 'node:crypto';
import { createTaxKit, type TaxKit } from '../tax/kit.ts';
import { admin as adminPrincipal } from '../stores/kit.ts';
import { createPlansService } from '../../src/modules/plans/index.ts';
import { createPostgresPlans } from '../../src/modules/plans/infra/postgres-plans.ts';
import { UNIT } from './fixtures.ts';

const say = (label: string, value: unknown): void => void process.stdout.write(`[ZATCA sandbox] ${label}: ${JSON.stringify(value)}\n`);

const LIVE = process.env['ZATCA_SANDBOX'] === '1';
const SANDBOX_OTP = '123345';
const SANDBOX_VAT = '399999999900003';

describe.skipIf(!LIVE)('ZTC-15: ZATCA developer-portal sandbox (opt-in, ZATCA_SANDBOX=1)', () => {
  let kit: TaxKit;
  beforeAll(async () => {
    kit = await createTaxKit();
  });
  afterAll(async () => {
    await kit.close();
  });

  it('onboards a store, passes the compliance checks, gets a production certificate, and reports an invoice and a credit note', async () => {
    const td = kit.http.h.td;
    // ZATCA's gateway checks a document's date against its own clock, so this test runs on the real time (the tests' fixed clock is years ahead).
    const clock = kit.http.h.clock;
    clock.advance(Date.now() - clock.now().getTime());
    const composition = composeApps({
      db: td.db,
      clock,
      urls: { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' },
      providers: createProviderCalls(),
      keyring: parseKeyring(`k1:${randomBytes(32).toString('base64')}`, 'k1'),
      fetch: createGuardedFetch(),
    });
    const m24 = composeM24({ db: td.db, clock, apps: composition });
    const einvoice = m24.einvoice;
    if (einvoice === undefined) throw new Error('composed');
    const shop = await kit.newShop({ currency: 'SAR', registered: true });
    await createPlansService({ repository: createPostgresPlans(td.db), clock }).changePlan(adminPrincipal(), { accountId: shop.merchant.owner.accountId, plan: 'growth' });
    const actor = shop.merchant.actor;
    // The sandbox gives every certificate its own test VAT number, and only that number may report through it (certificate-permissions).
    await kit.tax.saveSettings(actor, { registered: true, country: 'SA', taxNumber: SANDBOX_VAT, rate: '15', pricesIncludeTax: true, taxShipping: true, taxCodFee: true, sellerNameAr: 'مؤسسة النور للتجارة', sellerNameEn: 'Al Noor Trading', sellerAddressAr: 'الرياض، حي الملز', sellerAddressEn: 'Riyadh, Al Malaz' });
    // The sandbox's seller is the one the store's tax settings name; the tax number is a made-up valid one (15 digits, 3...3).
    say('details', (await einvoice.saveDetails(actor, { ...UNIT, environment: 'sandbox' })).unit?.state);
    say('compliance CSID', (await einvoice.requestCsid(actor, SANDBOX_OTP)).unit?.state);
    const step = async (label: string, run: () => Promise<{ readonly unit: { readonly state: string } | null }>): Promise<void> => {
      try {
        say(label, (await run()).unit?.state);
      } catch (error) {
        say(`${label} FAILED, ZATCA said`, (await einvoice.unit(actor)).unit?.failure);
        throw error;
      }
    };
    await step('compliance checks (invoice, credit note, debit note)', () => einvoice.runChecks(actor));
    await step('production CSID', () => einvoice.activate(actor));
    const placed = await kit.place(shop, { quantity: 3 });
    await kit.pay(shop, placed.orderId);
    const order = await kit.orders.getOrder(actor, placed.orderId);
    await kit.orders.refundOrder(actor, placed.orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }], reason: 'damaged' });
    await einvoice.signDue();
    await einvoice.reportDue();
    const rows = await kit.rows<{ document_kind: string; state: string; http_status: number | null; answer: unknown }>('SELECT document_kind, state, http_status, answer FROM einvoice_submissions WHERE store_id = $1 ORDER BY icv', [shop.merchant.storeId]);
    for (const row of rows) say(`reported ${row.document_kind}`, { state: row.state, http: row.http_status, messages: row.answer });
    expect(rows.map((r) => r.document_kind)).toEqual(['invoice', 'credit_note']);
    expect(rows.every((r) => r.state === 'reported' || r.state === 'warnings')).toBe(true);
  }, 120_000);
});
