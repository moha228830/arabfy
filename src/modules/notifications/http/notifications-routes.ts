// The merchant's notifications under /v1 (spec 14): the list, and marking them read. Both are `store`
// routes, so a store that is not the caller's is 404 before the handler runs (TEN-4).
import { z } from 'zod';
import { pickLanguage } from '../../../kernel/http/messages.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { NotificationsService } from '../application/service.ts';

export type NotificationsApi = Pick<NotificationsService, 'list' | 'markRead'>;

const READ = { kind: 'store', scope: 'read_orders', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_orders', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/notifications';

const LIST = z.object({
  limit: z.coerce.number().int().optional(),
  cursor: z.string().max(200).optional(),
  unread: z.enum(['true', 'false']).optional(),
});
const READ_BODY = z.strictObject({ ids: z.array(z.string().max(64)).max(100).optional() });

export function notificationsRoutes({ notifications }: { readonly notifications: NotificationsApi }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(BASE, READ, ({ actor, request }) => {
      const q = parseInput(LIST, request.query);
      return notifications.list(actor, {
        ...(q.limit === undefined ? {} : { limit: q.limit }),
        ...(q.cursor === undefined ? {} : { cursor: q.cursor }),
        unreadOnly: q.unread === 'true',
        language: pickLanguage(request.headers['accept-language']),
      });
    });
    routes.post(`${BASE}/read`, WRITE, ({ actor, request }) => {
      const body = parseInput(READ_BODY, request.body ?? {});
      return notifications.markRead(actor, body.ids === undefined ? {} : { ids: body.ids });
    });
  };
}
