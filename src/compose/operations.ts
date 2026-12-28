// The platform's operations, composed (spec 14, 18): notifications, plans, export, policies, product metrics
// and the admin console. What the application server needs from them is the three things only the admin
// module can give the kernel (the entry-aware authenticator and actor resolver, and the cookie guard of the
// admin host), their route plugins, their message dictionaries, and the one plugin the store host adds.
import { fileURLToPath } from 'node:url';
import type { AppConfig } from '../config.ts';
import type { Database } from '../kernel/db/index.ts';
import { createAdminSessionGuard, type AdminSessionGuard } from '../kernel/http/admin-session.ts';
import type { SessionAuthenticator, StoreActorResolver } from '../kernel/http/auth.ts';
import { ADMIN_MESSAGES } from '../modules/admin/http/messages.ts';
import { adminAccessRoutes } from '../modules/admin/http/access-routes.ts';
import { adminPage } from '../modules/admin/http/admin-page.ts';
import { adminRoutes } from '../modules/admin/http/admin-routes.ts';
import { adminCompleteRoutes } from '../modules/admin/http/complete-routes.ts';
import { adminOpsRoutes } from '../modules/admin/http/ops-routes.ts';
import { createPostgresAdmin } from '../modules/admin/infra/create-admin.ts';
import { EXPORT_MESSAGES } from '../modules/export/http/messages.ts';
import { exportRoutes } from '../modules/export/http/export-routes.ts';
import { createPostgresExport } from '../modules/export/infra/postgres-export.ts';
import { createExportService } from '../modules/export/index.ts';
import { METRICS_MESSAGES } from '../modules/metrics/http/messages.ts';
import { metricsRoutes } from '../modules/metrics/http/metrics-routes.ts';
import { createPostgresMetricsReader } from '../modules/metrics/infra/postgres-metrics.ts';
import { createProductMetrics } from '../modules/metrics/index.ts';
import { NOTIFICATIONS_MESSAGES } from '../modules/notifications/http/messages.ts';
import { notificationsRoutes } from '../modules/notifications/http/notifications-routes.ts';
import { PLANS_MESSAGES } from '../modules/plans/http/messages.ts';
import { planRoutes } from '../modules/plans/http/plan-routes.ts';
import { setPlatformDailyLimit } from '../modules/studio/infra/usage/limit-writes.ts';
import { planRepository } from './plan-repository.ts';
import { createPlansService } from '../modules/plans/index.ts';
import { POLICIES_MESSAGES } from '../modules/policies/http/messages.ts';
import { policyRoutes } from '../modules/policies/http/policy-routes.ts';
import { createPostgresPolicies } from '../modules/policies/infra/postgres-policies.ts';
import { createStorePolicies } from '../modules/policies/index.ts';
import { isStorePolicyKind } from '../modules/policies/application/kinds.ts';
import type { PolicyPageSource } from '../modules/themes/application/storefront/index.ts';
import type { Background } from './background.ts';
import { capsOf } from './limits.ts';
import { mergeMessages } from '../kernel/http/merge-messages.ts';
import { composeStaff } from './staff.ts';
import type { Feature } from './feature.ts';
import { legalPages } from './legal.ts';
import type { PlatformServices } from './platform.ts';

const ADMIN_ROOT = fileURLToPath(new URL('../../apps/admin/dist/', import.meta.url));

export interface Operations {
  /** What the application server is built with: the admin module's entry-aware sign-in and the admin host's cookie guard. */
  readonly server: { readonly authenticator: SessionAuthenticator; readonly storeActors: StoreActorResolver; readonly adminSessions: AdminSessionGuard };
  /** The operations (/v1, the admin console's page, the platform's legal pages) and the staff invitations. */
  readonly features: readonly Feature[];
  /** What the store host reads for a store's policy pages (/policies/<kind>): the theme draws them. */
  readonly policyPages: PolicyPageSource;
}

export function composeOperations(input: { readonly config: AppConfig; readonly db: Database; readonly services: PlatformServices; readonly background: Background }): Operations {
  const { config, db, services, background } = input;
  const { urls } = config;
  // One plans service for the merchant's plan route and for the admin's plan change; the admin's daily cut-off shows the configured default until an admin sets one.
  const plans = createPlansService({ repository: planRepository(db), clock: services.clock });
  const admin = createPostgresAdmin({
    setPlatformDailyLimit,
    db,
    identity: services.identity,
    stores: services.stores,
    plans,
    ...(config.studio === undefined ? {} : { defaultDailyCapMicroUsd: capsOf(config.studio).platformDailyMicroUsd }),
    clock: services.clock,
    secrets: config.secrets,
  });
  const policies = createStorePolicies({ repository: createPostgresPolicies(db), stores: { resolve: (subdomain) => db.resolveStore(subdomain) }, clock: services.clock });
  return {
    server: {
      authenticator: admin.entryAuthenticator(services.identity.authenticator),
      storeActors: admin.entryActors(services.stores),
      adminSessions: createAdminSessionGuard({ sessions: admin.sessions, hosts: urls, urls }),
    },
    features: [
      {
        id: 'operations',
        routes: [
      notificationsRoutes({ notifications: background.notifications.service }),
      planRoutes({ plans }),
      exportRoutes({ exports: createExportService({ repository: createPostgresExport(db), clock: services.clock }) }),
      policyRoutes({ policies }),
      metricsRoutes({ metrics: createProductMetrics({ reader: createPostgresMetricsReader(db), clock: services.clock }) }),
      adminRoutes({ admin, urls }),
      adminOpsRoutes({ admin }),
      adminCompleteRoutes({ admin }),
      adminAccessRoutes({ admin }),
      // The admin console (spec 13.5), built by `pnpm build:admin` before the server starts; it answers the admin host only.
      adminPage({ distRoot: ADMIN_ROOT, urls }),
      legalPages(urls),
        ],
        messages: mergeMessages(NOTIFICATIONS_MESSAGES, PLANS_MESSAGES, EXPORT_MESSAGES, POLICIES_MESSAGES, METRICS_MESSAGES, ADMIN_MESSAGES),
      },
      // Staff invitations by e-mail (spec 3), composed in staff.ts.
      composeStaff({ urls, services }),
    ],
    policyPages: { read: async (storeId, kind, locale) => (isStorePolicyKind(kind) ? await policies.textFor(storeId, kind, locale) : undefined) },
  };
}
