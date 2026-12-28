// The merchant's campaign routes (spec 18.15): drafts, preview, test, schedule, pause, resume and results.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { CampaignsService } from '../application/service.ts';

const READ = { kind: 'store', scope: 'read_marketing', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_marketing', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/marketing/campaigns';
const PARAMS = z.object({ campaignId: z.string().max(64) });
const BODY = z.strictObject({ name: z.string().max(200), segmentId: z.string().max(64).nullish(), content: z.record(z.string(), z.unknown()) });
const LANGUAGE = z.object({ language: z.enum(['ar', 'en']).default('ar') });
const SCHEDULE = z.strictObject({ at: z.iso.datetime({ offset: true }).optional() });

export function campaignRoutes({ campaigns }: { readonly campaigns: CampaignsService }): RoutePlugin {
  return (routes: RouteScope) => {
    const id = (params: unknown): string => parseInput(PARAMS, params).campaignId;
    routes.get(BASE, READ, async ({ actor }) => ({ items: await campaigns.list(actor) }));
    routes.post(BASE, WRITE, async ({ actor, request, reply }) => reply.code(201).send(await campaigns.create(actor, parseInput(BODY, request.body))));
    routes.get(`${BASE}/:campaignId`, READ, ({ actor, request }) => campaigns.get(actor, id(request.params)));
    routes.put(`${BASE}/:campaignId`, WRITE, async ({ actor, request }) => {
      await campaigns.update(actor, id(request.params), parseInput(BODY, request.body));
    });
    routes.delete(`${BASE}/:campaignId`, WRITE, async ({ actor, request }) => {
      await campaigns.remove(actor, id(request.params));
    });
    routes.get(`${BASE}/:campaignId/preview`, READ, ({ actor, request }) => campaigns.preview(actor, id(request.params), parseInput(LANGUAGE, request.query).language));
    routes.post(`${BASE}/:campaignId/test`, WRITE, ({ actor, request }) => campaigns.testSend(actor, id(request.params), parseInput(LANGUAGE, request.body).language));
    routes.post(`${BASE}/:campaignId/send`, WRITE, async ({ actor, request }) => {
      const at = parseInput(SCHEDULE, request.body).at;
      await campaigns.schedule(actor, id(request.params), at === undefined ? undefined : new Date(at));
    });
    routes.post(`${BASE}/:campaignId/pause`, WRITE, async ({ actor, request }) => {
      await campaigns.pause(actor, id(request.params));
    });
    routes.post(`${BASE}/:campaignId/resume`, WRITE, async ({ actor, request }) => {
      await campaigns.resume(actor, id(request.params));
    });
  };
}
