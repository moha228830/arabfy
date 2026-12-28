// The confirmation routes (spec 18.16): the settings, the list the orders screen filters by, the state of one order and the
// resend. All are marketing routes of the store: another store's id is a 404 before the handler runs.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import type { ConfirmationsService } from '../application/service.ts';
import { CONFIRMATION_MODES, CONFIRMATION_STATES } from '../application/service.ts';

const BASE = '/v1/stores/:storeId/marketing';
const READ = { kind: 'store', scope: 'read_marketing', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_marketing', storeParam: 'storeId' } as const;
const ORDER = z.object({ orderId: z.string().max(64) });
const SETTINGS = z.strictObject({
  mode: z.enum(CONFIRMATION_MODES),
  riskThreshold: z.number().int(),
  autoConfirm: z.boolean(),
  autoCancel: z.boolean(),
  noReplyHours: z.number().int(),
});
const LIST = z.object({
  state: z.enum(CONFIRMATION_STATES).optional(),
  orderIds: z.string().max(4000).optional(),
  limit: z.coerce.number().int().optional(),
  cursor: z.string().max(200).optional(),
});

export function confirmationRoutes({ confirmations }: { readonly confirmations: Pick<ConfirmationsService, 'getSettings' | 'saveSettings' | 'list' | 'get' | 'resend'> }): RoutePlugin {
  return (routes) => {
    routes.get(`${BASE}/confirmation-settings`, READ, ({ actor }) => confirmations.getSettings(actor));
    routes.put(`${BASE}/confirmation-settings`, WRITE, ({ actor, request }) => confirmations.saveSettings(actor, parseInput(SETTINGS, request.body)));
    routes.get(`${BASE}/confirmations`, READ, ({ actor, request }) => {
      const q = parseInput(LIST, request.query);
      return confirmations.list(actor, { state: q.state, limit: q.limit, cursor: q.cursor, orderIds: q.orderIds?.split(',') });
    });
    routes.get(`${BASE}/confirmations/:orderId`, READ, ({ actor, request }) => confirmations.get(actor, parseInput(ORDER, request.params).orderId));
    routes.post(`${BASE}/confirmations/:orderId/resend`, WRITE, ({ actor, request }) => confirmations.resend(actor, parseInput(ORDER, request.params).orderId));
  };
}
