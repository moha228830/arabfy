// The merchant's staff invitations (spec 3) and the store's activity log (spec 18.13), composed: the invitation service on Postgres, the directory of account
// addresses it asks of the identity module, the mailer (a log line until the mail provider lands, like the identity
// module's, and like it never the secret: the link carries the token, so the log names only who it was for), and the
// address of the panel's acceptance page. The routes are handed to the one application server through m7.
import { logLine } from './log.ts';
import { platformOrigin, type UrlConfig } from '../kernel/http/urls.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import { createStaffService } from '../modules/stores/index.ts';
import { createActivityService, type ActorNames } from '../modules/activity/index.ts';
import { activityRoutes } from '../modules/activity/http/activity-routes.ts';
import { createPostgresActivityReader } from '../modules/activity/infra/postgres-activity.ts';
import { timeZoneOf } from '../modules/overview/index.ts';
import { isCurrencyCode } from '../kernel/money/currencies.ts';
import { staffRoutes } from '../modules/stores/http/staff-routes.ts';
import { createPostgresInvites } from '../modules/stores/infra/postgres-invites.ts';
import { createPostgresKeyNames } from '../modules/developers/infra/postgres-keys.ts';
import type { PlatformServices } from './platform.ts';

export interface M9 {
  readonly plugins: readonly RoutePlugin[];
}

/** `actorNames`: names for actor kinds that are not people of the store (an API key, say), by kind (spec 18.13). */
export function composeM9(input: { readonly urls: UrlConfig; readonly services: PlatformServices; readonly actorNames?: Readonly<Record<string, ActorNames>> }): M9 {
  const { urls, services } = input;
  const staff = createStaffService({
    repository: createPostgresInvites(services.db, services.clock),
    directory: { emailsOf: (ids) => services.identity.emailsOf(ids) },
    mailer: {
      send(mail) {
        logLine('mail.staff_invite', { to: mail.to, groups: mail.groups.length });
        return Promise.resolve();
      },
    },
    links: { accept: (token) => `${platformOrigin(urls)}/panel/#/invite/${encodeURIComponent(token)}` },
    accountMfa: { enabledAmong: (ids) => services.identity.mfaEnabledAmong(ids) },
    clock: services.clock,
  });
    const activity = createActivityService({
    reader: createPostgresActivityReader(services.db),
    zoneOf: (currency) => (isCurrencyCode(currency) ? timeZoneOf(currency) : 'UTC'),
    people: (_storeId, ids) => services.identity.emailsOf(ids),
    // An API key's lines carry its name (spec 18.12); a caller may add names for other kinds.
    names: { api_key: createPostgresKeyNames(services.db), ...input.actorNames },
  });
  return { plugins: [staffRoutes({ staff, roles: services.stores }), activityRoutes({ activity })] };
}
