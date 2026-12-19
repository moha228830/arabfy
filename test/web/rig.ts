// A real Arabfy behind a real port, for the browser tests of the merchant page: Postgres (a database of
// its own, built from bootstrap and the migrations), the identity and stores use cases, the compat
// routes and the page. Only the password hasher is a fake: the browser image's Node has no argon2.
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { systemClock } from '../../src/kernel/clock.ts';
import { createDatabase } from '../../src/kernel/db/index.ts';
import { runMigrations } from '../../src/kernel/db/migrate.ts';
import type { AuditLog } from '../../src/kernel/http/audit.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { createUuidV7Generator } from '../../src/kernel/ids.ts';
import { compatRoutes, merchantPage } from '../../src/modules/compat/http/routes.ts';
import { DEFAULT_ATTEMPT_POLICY, createIdentity, createSessionAuthenticator, type MailSender, type PasswordHasher } from '../../src/modules/identity/index.ts';
import { createPostgresIdentityStore } from '../../src/modules/identity/infra/postgres-identity-store.ts';
import { createStoresService } from '../../src/modules/stores/index.ts';
import { createPostgresStores } from '../../src/modules/stores/infra/postgres-stores.ts';
import { adminClient, adminPool, dropDatabase } from '../support/admin.ts';

export const WEB_ROOT = fileURLToPath(new URL('../../apps/web', import.meta.url));
const BOOTSTRAP = fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url));

const URLS: UrlConfig = { scheme: 'http', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };

/** A hash with the shape of an argon2id one, so a column check on it passes, that only this fake can verify. */
function fakeHash(password: string): string {
  const digest = createHash('sha256').update(password).digest('base64url');
  return `$argon2id$v=19$m=16,t=2,p=1${'a'.repeat(22)}${digest}`;
}

const FAKE_HASHER: PasswordHasher = {
  hash: (password) => Promise.resolve(fakeHash(password)),
  verify: (password, stored) => Promise.resolve(stored !== undefined && stored === fakeHash(password)),
};

const NO_MAIL: MailSender = { sendConfirmationCode: () => Promise.resolve() };
const NO_AUDIT: AuditLog = { append: () => Promise.resolve() };

export interface PageRig {
  /** `http://127.0.0.1:<port>` */
  readonly origin: string;
  close(): Promise<void>;
}

export async function startPageRig(options: { readonly webRoot?: string } = {}): Promise<PageRig> {
  const name = `arabfy_w_${randomBytes(6).toString('hex')}`;
  const maintenance = await adminClient('postgres');
  try {
    await maintenance.query(`CREATE DATABASE "${name}"`);
  } finally {
    await maintenance.end();
  }
  const inDatabase = await adminClient(name);
  try {
    await inDatabase.query(await readFile(BOOTSTRAP, 'utf8'));
  } finally {
    await inDatabase.end();
  }
  await runMigrations({ database: name });
  const admin = adminPool(name);
  await admin.query("UPDATE identity_settings SET value = 'open' WHERE key = 'signup_mode'");

  const db = createDatabase({ database: name });
  const clock = systemClock;
  const store = createPostgresIdentityStore(db);
  const identity = createIdentity({
    store,
    hasher: FAKE_HASHER,
    mail: NO_MAIL,
    clock,
    newId: createUuidV7Generator(clock),
    random: randomBytes,
    attempts: DEFAULT_ATTEMPT_POLICY,
  });
  const accountEmail = {
    async emailConfirmed(accountId: string): Promise<boolean> {
      const r = await admin.query<{ confirmed: boolean }>('SELECT email_confirmed_at IS NOT NULL AS confirmed FROM accounts WHERE id = $1', [accountId]);
      return r.rows[0]?.confirmed === true;
    },
  };
  const stores = createStoresService({ repository: createPostgresStores(db, clock), clock, accountEmail });
  const server: HttpServer = createHttpServer({
    authenticator: createSessionAuthenticator({ store, clock }),
    storeActors: { actorIn: (principal, storeId) => stores.actorIn(principal, storeId) },
    audit: NO_AUDIT,
    messages: createMessageCatalog(KERNEL_MESSAGES),
  });
  await server.register(compatRoutes({ identity, stores, clock, urls: URLS }));
  await server.register(merchantPage({ webRoot: options.webRoot ?? process.env['ARABFY_WEB_ROOT'] ?? WEB_ROOT }));
  await server.ready();
  await server.app.listen({ host: '127.0.0.1', port: 0 });
  const address = server.app.server.address();
  if (address === null || typeof address === 'string') throw new Error('the page rig did not get a port');
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    async close() {
      await server.close();
      await db.close();
      await admin.end();
      await dropDatabase(name);
    },
  };
}
