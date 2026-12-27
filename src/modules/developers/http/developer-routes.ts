// The developers routes (spec 18.12): API keys and webhooks. The owner's alone (`write_staff`), and closed to every key.
// A token or a signing secret is in the answer that makes it and in no other; that answer is not cached or kept.
import { z } from 'zod';
import { secretAnswers } from '../../../kernel/http/idempotency.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { ApiKeyService } from '../application/keys.ts';
import type { WebhookService } from '../application/webhooks.ts';

export interface DeveloperRoutesDeps {
  readonly keys: ApiKeyService;
  readonly webhooks: WebhookService;
}

const KEY_BODY = z.object({ name: z.string().max(200), scopes: z.array(z.string().max(60)).max(60), expiresAt: z.iso.datetime({ offset: true }).nullish() }).strict();
const ENDPOINT_BODY = z.object({ url: z.string().max(600), topics: z.array(z.string().max(60)).max(30) }).strict();
const PATCH_BODY = z.object({ url: z.string().max(600).optional(), topics: z.array(z.string().max(60)).max(30).optional(), enabled: z.boolean().optional() }).strict();
const KEY_PARAMS = z.object({ keyId: z.string() });
const ENDPOINT_PARAMS = z.object({ endpointId: z.string() });
const DELIVERY_PARAMS = z.object({ endpointId: z.string(), deliveryId: z.string() });

const ACCESS = { kind: 'store', scope: 'write_staff', storeParam: 'storeId' } as const;

export function developerRoutes({ keys, webhooks }: DeveloperRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    const base = '/v1/stores/:storeId';
    routes.get(`${base}/api-keys`, ACCESS, async ({ actor, reply }) => reply.header('cache-control', 'no-store').send(await keys.list(actor)));
    routes.post(`${base}/api-keys`, ACCESS, async ({ actor, request, reply }) => {
      const body = parseInput(KEY_BODY, request.body);
      const made = await keys.create(actor, { name: body.name, scopes: body.scopes, expiresAt: body.expiresAt === undefined || body.expiresAt === null ? undefined : new Date(body.expiresAt) });
      secretAnswers.add(reply);
      return reply.status(201).header('cache-control', 'no-store').send(made);
    });
    routes.post(`${base}/api-keys/:keyId/revoke`, ACCESS, async ({ actor, request, reply }) => {
      await keys.revoke(actor, parseInput(KEY_PARAMS, request.params).keyId);
      return reply.status(204).send();
    });

    routes.get(`${base}/webhooks`, ACCESS, async ({ actor, reply }) => reply.header('cache-control', 'no-store').send(await webhooks.list(actor)));
    routes.post(`${base}/webhooks`, ACCESS, async ({ actor, request, reply }) => {
      const made = await webhooks.create(actor, parseInput(ENDPOINT_BODY, request.body));
      secretAnswers.add(reply);
      return reply.status(201).header('cache-control', 'no-store').send(made);
    });
    routes.patch(`${base}/webhooks/:endpointId`, ACCESS, async ({ actor, request, reply }) => {
      const { endpointId } = parseInput(ENDPOINT_PARAMS, request.params);
      return reply.send({ endpoint: await webhooks.update(actor, endpointId, parseInput(PATCH_BODY, request.body)) });
    });
    routes.delete(`${base}/webhooks/:endpointId`, ACCESS, async ({ actor, request, reply }) => {
      await webhooks.remove(actor, parseInput(ENDPOINT_PARAMS, request.params).endpointId);
      return reply.status(204).send();
    });
    routes.post(`${base}/webhooks/:endpointId/rotate-secret`, ACCESS, async ({ actor, request, reply }) => {
      const made = await webhooks.rotateSecret(actor, parseInput(ENDPOINT_PARAMS, request.params).endpointId);
      secretAnswers.add(reply);
      return reply.header('cache-control', 'no-store').send(made);
    });
    routes.get(`${base}/webhooks/:endpointId/deliveries`, ACCESS, async ({ actor, request, reply }) => {
      const log = await webhooks.deliveries(actor, parseInput(ENDPOINT_PARAMS, request.params).endpointId);
      return reply.header('cache-control', 'no-store').send(log);
    });
    routes.post(`${base}/webhooks/:endpointId/test`, ACCESS, async ({ actor, request, reply }) =>
      reply.status(202).send(await webhooks.sendTest(actor, parseInput(ENDPOINT_PARAMS, request.params).endpointId)),
    );
    routes.post(`${base}/webhooks/:endpointId/deliveries/:deliveryId/resend`, ACCESS, async ({ actor, request, reply }) => {
      const { endpointId, deliveryId } = parseInput(DELIVERY_PARAMS, request.params);
      await webhooks.resend(actor, endpointId, deliveryId);
      return reply.status(202).send({});
    });
  };
}
