// Identity and stores on Postgres, joined the one way they may be, and what the catalog asks of the picture library.
import type { Clock } from '../kernel/clock.ts';
import { systemClock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import type { UrlConfig } from '../kernel/http/urls.ts';
import type { MediaImages } from '../modules/catalog/index.ts';
import { createPostgresFunnelRecorder } from '../modules/metrics/infra/postgres-funnel.ts';
import { createPostgresIdentity } from '../modules/identity/infra/create-identity.ts';
import type { MailSender } from '../modules/identity/application/ports.ts';
import { createLogMailSender } from '../modules/identity/infra/log-mail-sender.ts';
import type { Identity } from '../modules/identity/index.ts';
import type { Keyring } from '../kernel/secrets/keyring.ts';
import { qrSvg } from '../modules/tax/index.ts';
import { mediaUrl, type MediaRepository } from '../modules/media/index.ts';
import { createPostgresStores } from '../modules/stores/infra/postgres-stores.ts';
import { createStoresService, type StoresService } from '../modules/stores/index.ts';
import { withSignupRecorded } from './funnel-hooks.ts';
import { logLine } from './log.ts';

/** What the composition root has built by the time a module brings its own routes. */
export interface PlatformServices {
  readonly identity: Identity;
  readonly stores: StoresService;
  readonly db: Database;
  readonly clock: Clock;
}

/** Identity and stores on Postgres, joined the one way they may be: stores asks identity whether an email is confirmed. */
export function composePlatform(db: Database, mail: MailSender = createLogMailSender(logLine), secrets?: Keyring): PlatformServices {
  // A registration that took is a funnel step too (spec 18): the wrapper writes it and never fails the registration.
  const identity = withSignupRecorded(createPostgresIdentity({ db, mail, secrets, qr: (text) => qrSvg(text, 200) }), createPostgresFunnelRecorder(db), systemClock);
  const stores = createStoresService({
    repository: createPostgresStores(db, systemClock),
    accountEmail: { emailConfirmed: (accountId) => identity.isEmailConfirmed(accountId) },
    accountMfa: { enabledAmong: (ids) => identity.mfaEnabledAmong(ids) },
    clock: systemClock,
  });
  return { identity, stores, db, clock: systemClock };
}

/** What the catalog asks of the picture library: the store's own picture by id, with the address the storefront prints. */
export function catalogMedia(repository: MediaRepository, urls: UrlConfig): MediaImages {
  return {
    async lookup(storeId, mediaId) {
      const found = await repository.find(storeId, mediaId);
      if (found === undefined) return { kind: 'none' };
      if (found.kind !== 'image' || found.width === undefined || found.height === undefined) return { kind: 'other' };
      return { kind: 'image', id: found.id, src: mediaUrl(urls, storeId, found), width: found.width, height: found.height };
    },
  };
}
