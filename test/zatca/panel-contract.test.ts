// ZTC-13, ZTC-14 (the contract): the panel's own typed e-invoicing client, with its paths, bodies and Zod schemas, is pointed at the REAL
// routes. A refused request or a parse failure here is a defect between the panel and the server, never a flaw of a hand-written mock.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi, type Api } from '../../apps/panel/src/api/api.ts';
import { createHttp } from '../../apps/panel/src/api/http.ts';
import { createZatcaKit, ZATCA_TEST_OTP, type ZatcaKit } from './kit.ts';
import type { TaxShop } from '../tax/kit.ts';

let kit: ZatcaKit;
let shop: TaxShop;
let api: Api;

beforeAll(async () => {
  kit = await createZatcaKit();
  shop = await kit.saudiShop();
  const door: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const method = (['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).find((m) => m === (init?.method ?? 'GET'));
    if (method === undefined) throw new Error('a method the API has no route for');
    const payload = typeof init?.body === 'string' ? init.body : undefined;
    const response = await kit.api.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
    return new Response(response.statusCode === 204 ? null : response.body, { status: response.statusCode, headers: { 'content-type': response.headers['content-type'] ?? 'application/json' } });
  };
  api = createApi(createHttp({ fetch: door, token: () => shop.merchant.owner.sessionToken, language: () => 'ar' as const }));
});
afterAll(async () => {
  await kit.close();
});


describe('the panel against the e-invoicing routes', () => {
  it('walks the four steps as the screen does, and reads every answer', async () => {
    const id = shop.merchant.storeId;
    const first = await api.einvoice.unit(id);
    expect(first).toMatchObject({ eligible: true, unit: null });
    const details = kit.details();
    expect((await api.einvoice.saveDetails(id, details)).unit).toMatchObject({ state: 'draft', environment: 'sandbox', signed: '0' });
    expect((await api.einvoice.requestCsid(id, ZATCA_TEST_OTP)).unit?.state).toBe('csid_issued');
    expect((await api.einvoice.runChecks(id)).unit?.state).toBe('checked');
    expect((await api.einvoice.activate(id)).unit?.state).toBe('active');
    expect((await api.einvoice.renew(id, ZATCA_TEST_OTP)).unit?.state).toBe('active');
  });

  it('reads a failed step the way the screen shows it', async () => {
    const other = await kit.saudiShop();
    const id = other.merchant.storeId;
    await api.einvoice.unit(id).catch(() => undefined);
    await kit.einvoice.saveDetails(other.merchant.actor, kit.details());
    await kit.einvoice.requestCsid(other.merchant.actor, '000000').catch(() => undefined);
    const view = await kit.einvoice.unit(other.merchant.actor);
    expect(view.unit?.failure?.code).toBe('otp_rejected');
    expect(view.unit?.failure?.messages[0]?.code).toBe('Invalid-OTP');
  });

  it('reads the documents\' states, the store-wide list and the counts', async () => {
    const id = shop.merchant.storeId;
    const { invoiceId } = await kit.invoice(shop);
    expect((await api.einvoice.statuses(id, 'invoice', [invoiceId]))[invoiceId]).toEqual({ state: 'queued', overdue: false });
    await kit.einvoice.signDue();
    await kit.einvoice.reportDue();
    expect((await api.einvoice.statuses(id, 'invoice', [invoiceId]))[invoiceId]).toEqual({ state: 'reported', overdue: false });
    const all = await api.einvoice.submissions(id, 'all');
    expect(all.items.map((i) => i.documentId)).toContain(invoiceId);
    expect((await api.einvoice.submissions(id, 'attention')).items).toEqual([]);
    expect(await api.einvoice.attention(id)).toEqual({ rejected: 0, overdue: 0, pending: 0 });
  });
});
