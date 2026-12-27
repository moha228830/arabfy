// RPT-9 (spec 18.10): every report route asks `read_reports`; a member without it gets 403, one in the «التقارير» group reads; an
// export of a list asks the right that reads the list; the download link `GET /v1/report-exports/:storeId/:exportId/file` needs no
// sign-in, only its signature.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';
import { REPORTS_MESSAGES } from '../../src/modules/reports/http/messages.ts';
import { reportRoutes } from '../../src/modules/reports/http/report-routes.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { freshIp, registerAccount } from '../identity/kit.ts';
import { createReportKit, type ReportKit, type TaxShop } from './kit.ts';

let kit: ReportKit;
let server: HttpServer;
let shop: TaxShop;
beforeAll(async () => {
  kit = await createReportKit();
  const http = kit.http;
  server = createHttpServer({
    authenticator: http.h.identity.authenticator,
    storeActors: http.stores,
    audit: createPostgresAudit({ db: http.h.td.db, clock: http.h.clock }),
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, REPORTS_MESSAGES)),
  });
  await server.register(reportRoutes({ reports: kit.reports, exports: kit.exports }));
  await server.ready();
  kit.at('2030-04-10T09:00:00Z');
  shop = await kit.newShop();
  await kit.place(shop);
  await kit.settle();
});
afterAll(async () => {
  await server.close();
  await kit.close();
});

async function member(groups: readonly string[]): Promise<string> {
  const account = await registerAccount(kit.http.h, { ip: freshIp() });
  await kit.http.stores.inviteStaff(shop.merchant.actor, { accountId: account.accountId, groups });
  return account.sessionToken;
}

const call = (method: 'GET' | 'POST', url: string, token: string | null, body?: object) =>
  server.app.inject({ method, url, headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), 'accept-language': 'en' }, ...(body === undefined ? {} : { payload: body }) });

const base = () => `/v1/stores/${shop.merchant.storeId}`;
const RANGE = 'from=2030-04-01&to=2030-04-30';

describe('the report routes', () => {
  it('the owner and a member of the reports group read; a member of another group is refused with 403', async () => {
    const owner = await call('GET', `${base()}/reports/sales?${RANGE}`, shop.merchant.owner.sessionToken);
    expect(owner.statusCode).toBe(200);
    expect(owner.json()).toMatchObject({ kind: 'sales', currency: 'SAR', totals: { orders: '1' } });
    expect(owner.headers['cache-control']).toContain('no-store');

    const reader = await member(['reports']);
    const clerk = await member(['orders', 'catalog', 'settings']);
    expect((await call('GET', `${base()}/reports/sales?${RANGE}`, reader)).statusCode).toBe(200);
    for (const kind of ['sales', 'products', 'payments', 'top-customers', 'tax']) {
      expect((await call('GET', `${base()}/reports/${kind}?${RANGE}`, clerk)).statusCode, kind).toBe(403);
    }
    expect((await call('POST', `${base()}/report-exports/sales`, clerk, {})).statusCode).toBe(403);
    expect((await call('GET', `${base()}/report-exports/sales`, clerk)).statusCode).toBe(403);
    expect((await call('POST', `${base()}/report-exports/list-orders`, reader, {})).statusCode).toBe(403);
    expect((await call('POST', `${base()}/report-exports/list-orders`, clerk, {})).statusCode).toBe(201);
    await kit.exports.runDue();
    expect((await call('GET', `${base()}/reports/sales?${RANGE}`, null)).statusCode).toBe(401);
  });

  it('refuses a bad range and an unknown query word, in the asked language', async () => {
    const token = shop.merchant.owner.sessionToken;
    const inverted = await call('GET', `${base()}/reports/sales?from=2030-05-01&to=2030-04-01`, token);
    expect(inverted.statusCode).toBe(400);
    expect(inverted.body).toContain('The start date is after the end date');
    expect((await call('GET', `${base()}/reports/sales?by=year`, token)).statusCode).toBe(400);
  });

  it('asks for an export, then downloads it by the signed link without signing in', async () => {
    const token = shop.merchant.owner.sessionToken;
    const asked = await call('POST', `${base()}/report-exports/sales`, token, { from: '2030-04-01', to: '2030-04-30', lang: 'en' });
    expect(asked.statusCode).toBe(201);
    await kit.exports.runDue();
    const ready = (await call('GET', `${base()}/report-exports/sales`, token)).json<{ export: { status: string; downloadPath: string } }>().export;
    expect(ready.status).toBe('ready');
    const file = await call('GET', ready.downloadPath, null);
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(file.headers['content-disposition']).toMatch(/^attachment; filename="sales-\d{4}-\d{2}-\d{2}\.csv"$/u);
    expect(file.body).toContain('2030-04-10');
    expect((await call('GET', `${ready.downloadPath}0`, null)).statusCode).toBe(404);
    // the same signed link with another store's id in the path opens nothing
    const other = await kit.newShop();
    expect((await call('GET', ready.downloadPath.replace(shop.merchant.storeId, other.merchant.storeId), null)).statusCode).toBe(404);
  });
});
