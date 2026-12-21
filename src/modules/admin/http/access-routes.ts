// The merchant surface's two routes about an admin's entry (UI-9): the banner of the panel asks whether the
// token it holds is an entry, and the owner reads, in their own log, every time the platform team came in.
// Both are `principal` routes: an ordinary account asking about itself, or an admin holding an entry token.
import { z } from 'zod';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { Admin } from '../application/service.ts';

export type AdminAccessApi = Pick<Admin, 'currentEntry' | 'leaveEntry' | 'accessLog'>;

const PARAMS = z.object({ storeId: z.string().max(64) });

export function adminAccessRoutes({ admin }: { readonly admin: AdminAccessApi }): RoutePlugin {
  return (routes) => {
    routes.get('/v1/impersonation', { kind: 'principal' }, async ({ principal }) => {
      const entry = await admin.currentEntry(principal);
      return entry === undefined ? { active: false } : { active: true, storeId: entry.storeId, startedAt: entry.startedAt, expiresAt: entry.expiresAt, store: entry.store };
    });
    routes.delete('/v1/impersonation', { kind: 'principal' }, async ({ principal }) => {
      await admin.leaveEntry(principal);
    });
    routes.get('/v1/account/stores/:storeId/admin-access', { kind: 'principal' }, async ({ principal, request }) => ({
      entries: await admin.accessLog(principal, parseInput(PARAMS, request.params).storeId),
    }));
  };
}
