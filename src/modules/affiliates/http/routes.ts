// The merchant's affiliate routes (spec 18.14).
import { z } from 'zod';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import { storeOrigin, checkoutOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import type { AffiliateService } from '../application/service.ts';

const READ = { kind: 'store', scope: 'read_marketing', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_marketing', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/marketing';
const ID = z.object({ affiliateId: z.string().max(64) });
const BODY = z.strictObject({ name: z.string().max(200), phone: z.string().max(40).optional(), email: z.string().max(300).optional(), code: z.string().max(40).optional(), ratePercent: z.string().max(10), enabled: z.boolean().optional() });
const SETTINGS = z.strictObject({ cookieDays: z.number().int(), returnWindowDays: z.number().int() });
const PAY = z.strictObject({ reference: z.string().max(200).optional(), paidOn: z.string().max(10) });

const id = (request: { params: unknown }): string => parseInput(ID, request.params).affiliateId;

export function affiliateRoutes({ affiliates, urls }: { readonly affiliates: AffiliateService; readonly urls: UrlConfig }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(`${BASE}/affiliate-settings`, READ, ({ actor }) => affiliates.settings(actor));
    routes.put(`${BASE}/affiliate-settings`, WRITE, ({ actor, request }) => affiliates.saveSettings(actor, parseInput(SETTINGS, request.body)));
    routes.get(`${BASE}/affiliates`, READ, async ({ actor }) => ({ storeUrl: storeOrigin(urls, await affiliates.subdomain(actor)), affiliates: await affiliates.list(actor) }));
    routes.post(`${BASE}/affiliates`, WRITE, async ({ actor, request, reply }) => reply.code(201).send(await affiliates.create(actor, parseInput(BODY, request.body))));
    routes.put(`${BASE}/affiliates/:affiliateId`, WRITE, ({ actor, request }) => affiliates.update(actor, id(request), parseInput(BODY, request.body)));
    routes.delete(`${BASE}/affiliates/:affiliateId`, WRITE, async ({ actor, request }) => {
      await affiliates.remove(actor, id(request));
    });
    routes.get(`${BASE}/affiliates/:affiliateId/statement`, READ, ({ actor, request }) => affiliates.statement(actor, id(request)));
    routes.post(`${BASE}/affiliates/:affiliateId/payouts`, WRITE, ({ actor, request }) => affiliates.pay(actor, id(request), parseInput(PAY, request.body)));
    routes.post(`${BASE}/affiliates/:affiliateId/link`, WRITE, async ({ actor, request, reply }) => reply.header('cache-control', 'no-store').send({ url: `${checkoutOrigin(urls)}/partner/${(await affiliates.issueLink(actor, id(request))).token}` }));
    routes.delete(`${BASE}/affiliates/:affiliateId/link`, WRITE, async ({ actor, request }) => {
      await affiliates.revokeLink(actor, id(request));
    });
  };
}
