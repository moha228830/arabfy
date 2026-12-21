// The merchant's staff invitations (spec 3), composed: the invitation service on Postgres, the directory of account
// addresses it asks of the identity module, the mailer (a log line until the mail provider lands, like the identity
// module's, and like it never the secret: the link carries the token, so the log names only who it was for), and the
// address of the panel's acceptance page. The routes are handed to the one application server through m7.
import { logLine } from './log.ts';
import { platformOrigin, type UrlConfig } from '../kernel/http/urls.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import { createStaffService } from '../modules/stores/index.ts';
import { staffRoutes } from '../modules/stores/http/staff-routes.ts';
import { createPostgresInvites } from '../modules/stores/infra/postgres-invites.ts';
import type { PlatformServices } from './platform.ts';

export interface M9 {
  readonly plugins: readonly RoutePlugin[];
}

export function composeM9(input: { readonly urls: UrlConfig; readonly services: PlatformServices }): M9 {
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
    clock: services.clock,
  });
  return { plugins: [staffRoutes({ staff })] };
}
