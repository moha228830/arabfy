// The rest of the admin host's routes (spec 13.5): the sign-up list, the "اطلب متجرك" requests, the build
// jobs and what they cost, the daily cap, the audit log and the health of the system. Every one is the
// admin cookie session's, and the writes carry the CSRF token the guard checks before the handler runs.
import { z } from 'zod';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { Admin } from '../application/service.ts';

export type AdminOpsApi = Pick<
  Admin,
  | 'allowedEmails'
  | 'allowEmail'
  | 'disallowEmail'
  | 'signupMode'
  | 'setSignupMode'
  | 'serviceRequests'
  | 'markRequest'
  | 'buildJobs'
  | 'usage'
  | 'setDailyCap'
  | 'auditLog'
  | 'health'
>;

const ADMIN = { kind: 'platform_admin', credential: 'admin_cookie' } as const;
const PAGE = { limit: z.coerce.number().int().optional(), offset: z.coerce.number().int().optional() };
const EMAIL = z.strictObject({ email: z.string().max(254) });
const MODE = z.strictObject({ mode: z.enum(['list', 'open']) });
const REQUESTS = z.object({ status: z.enum(['pending', 'replied', 'closed']).optional(), ...PAGE });
const REQUEST_PARAMS = z.object({ requestId: z.string().max(64) });
const REQUEST_STATUS = z.strictObject({ status: z.enum(['pending', 'replied', 'closed']) });
const JOBS = z.object({ state: z.string().max(30).optional(), storeId: z.string().max(64).optional(), ...PAGE });
const CAP = z.strictObject({ limitMicroUsd: z.string().regex(/^\d{1,13}$/u) });
const AUDIT = z.object({ storeId: z.string().max(64).optional(), store: z.string().max(200).optional(), action: z.string().max(80).optional(), actorKind: z.string().max(20).optional(), ...PAGE });

export function adminOpsRoutes({ admin }: { readonly admin: AdminOpsApi }): RoutePlugin {
  return (routes) => {
    routes.get('/v1/admin/allowlist', ADMIN, async ({ principal }) => ({ emails: await admin.allowedEmails(principal), mode: await admin.signupMode(principal) }));
    routes.post('/v1/admin/allowlist', ADMIN, async ({ principal, request }) => {
      await admin.allowEmail(principal, parseInput(EMAIL, request.body).email);
    });
    routes.post('/v1/admin/allowlist/remove', ADMIN, async ({ principal, request }) => {
      await admin.disallowEmail(principal, parseInput(EMAIL, request.body).email);
    });
    routes.put('/v1/admin/signup-mode', ADMIN, async ({ principal, request }) => {
      await admin.setSignupMode(principal, parseInput(MODE, request.body).mode);
    });

    routes.get('/v1/admin/requests', ADMIN, ({ principal, request }) => admin.serviceRequests(principal, parseInput(REQUESTS, request.query)));
    routes.post('/v1/admin/requests/:requestId/status', ADMIN, async ({ principal, request }) => {
      await admin.markRequest(principal, parseInput(REQUEST_PARAMS, request.params).requestId, parseInput(REQUEST_STATUS, request.body).status);
    });

    routes.get('/v1/admin/jobs', ADMIN, ({ principal, request }) => admin.buildJobs(principal, parseInput(JOBS, request.query)));
    routes.get('/v1/admin/usage', ADMIN, ({ principal }) => admin.usage(principal));
    routes.put('/v1/admin/cap', ADMIN, async ({ principal, request }) => {
      const { limitMicroUsd } = parseInput(CAP, request.body);
      await admin.setDailyCap(principal, BigInt(limitMicroUsd));
    });

    routes.get('/v1/admin/audit', ADMIN, ({ principal, request }) => admin.auditLog(principal, parseInput(AUDIT, request.query)));
    routes.get('/v1/admin/health', ADMIN, ({ principal }) => admin.health(principal));
  };
}
