// A real Arabfy behind real ports for the browser tests of the store panel: Postgres (a database of
// its own, built from bootstrap and the migrations), identity, stores, catalog, content and media on it,
// the merchant page, the panel and the media host. Only the password hasher is a fake: the browser
// image's Node has no argon2. The panel is built here, from its sources, before the server starts.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import Fastify from 'fastify';
import { systemClock } from '../../src/kernel/clock.ts';
import { createDatabase } from '../../src/kernel/db/index.ts';
import { runMigrations } from '../../src/kernel/db/migrate.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { mediaOrigin, type UrlConfig } from '../../src/kernel/http/urls.ts';
import { createUuidV7Generator } from '../../src/kernel/ids.ts';
import { catalogRoutes } from '../../src/modules/catalog/http/catalog-routes.ts';
import { CATALOG_MESSAGES } from '../../src/modules/catalog/http/messages.ts';
import { createPostgresCatalog } from '../../src/modules/catalog/infra/postgres-catalog.ts';
import { createCatalogService } from '../../src/modules/catalog/index.ts';
import { mediaImagesOf } from '../catalog/kit.ts';
import { compatRoutes, merchantPage, previewFrameSource } from '../../src/modules/compat/http/routes.ts';
import { panelPage } from '../../src/modules/compat/http/panel-page.ts';
import { composePanelHome } from '../../src/compose/panel-home.ts';
import { composeTax } from '../../src/compose/tax.ts';
import { composeDevelopers } from '../../src/compose/developers.ts';
import { composeRewards } from '../../src/compose/rewards.ts';
import { composeMessaging } from '../../src/compose/messaging.ts';
import { createDispatcher } from '../../src/kernel/events/index.ts';
import { parseKeyring } from '../../src/kernel/secrets/index.ts';
import { CONFIRMATIONS_MESSAGES } from '../../src/modules/confirmations/http/messages.ts';
import { NOTIFICATIONS_MESSAGES } from '../../src/modules/notifications/http/messages.ts';
import { notificationsRoutes } from '../../src/modules/notifications/http/notifications-routes.ts';
import { createPostgresNotifications } from '../../src/modules/notifications/infra/create-notifications.ts';
import { createLogMailer } from '../../src/modules/notifications/infra/log-mailer.ts';
import { contentRoutes } from '../../src/modules/content/http/content-routes.ts';
import { CONTENT_MESSAGES } from '../../src/modules/content/http/messages.ts';
import { createPostgresContent } from '../../src/modules/content/infra/postgres-content.ts';
import { createContentService, type FormIntake } from '../../src/modules/content/index.ts';
import { DEFAULT_ATTEMPT_POLICY, createIdentity, createSessionAuthenticator, type MailSender, type PasswordHasher } from '../../src/modules/identity/index.ts';
import { identityRoutes } from '../../src/modules/identity/http/account-routes.ts';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';
import { createPostgresIdentityStore } from '../../src/modules/identity/infra/postgres-identity-store.ts';
import { installMediaBody } from '../../src/modules/media/http/body.ts';
import { installMediaHost } from '../../src/modules/media/http/media-host.ts';
import { MEDIA_MESSAGES } from '../../src/modules/media/http/messages.ts';
import { mediaRoutes } from '../../src/modules/media/http/media-routes.ts';
import { createDiskBlobStore } from '../../src/modules/media/infra/disk-blob-store.ts';
import { createDiskDerivatives } from '../../src/modules/media/infra/disk-derivatives.ts';
import { createSharpImages } from '../../src/modules/media/infra/sharp-images.ts';
import { createPostgresMedia } from '../../src/modules/media/infra/postgres-media.ts';
import { createMediaService } from '../../src/modules/media/index.ts';
import { createActivityService } from '../../src/modules/activity/index.ts';
import { activityRoutes } from '../../src/modules/activity/http/activity-routes.ts';
import { createPostgresActivityReader } from '../../src/modules/activity/infra/postgres-activity.ts';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { qrSvg } from '../../src/modules/tax/index.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { storeRoutes } from '../../src/modules/stores/http/store-routes.ts';
import { staffRoutes } from '../../src/modules/stores/http/staff-routes.ts';
import { createPostgresInvites } from '../../src/modules/stores/infra/postgres-invites.ts';
import { createStaffService } from '../../src/modules/stores/index.ts';
import { createStoresService } from '../../src/modules/stores/index.ts';
import { createPostgresStores } from '../../src/modules/stores/infra/postgres-stores.ts';
import { adminClient, adminPool, dropDatabase } from '../support/admin.ts';
import { messagesOf, routesOf } from '../../src/compose/feature.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const WEB_ROOT = join(ROOT, 'apps/web');
export const PANEL_DIST = join(ROOT, 'apps/panel/dist');
const BOOTSTRAP = join(ROOT, 'db/bootstrap.sql');

/** `pnpm build:panel`, run the way the package script runs it, so the tests load the build users get. */
export async function buildPanel(): Promise<void> {
  const vite = join(dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin/vite.js');
  await promisify(execFile)(process.execPath, [vite, 'build', '--config', 'apps/panel/vite.config.ts'], { cwd: ROOT });
}

function fakeHash(password: string): string {
  const digest = createHash('sha256').update(password).digest('base64url');
  return `$argon2id$v=19$m=16,t=2,p=1${'a'.repeat(22)}${digest}`;
}
const FAKE_HASHER: PasswordHasher = {
  hash: (password) => Promise.resolve(fakeHash(password)),
  verify: (password, stored) => Promise.resolve(stored !== undefined && stored === fakeHash(password)),
};
const NO_MAIL: MailSender = { sendConfirmationCode: () => Promise.resolve() };
const NO_FORM_MAIL = { send: () => Promise.resolve() };

export interface PanelRig {
  /** `http://127.0.0.1:<port>`: the page and the panel. */
  readonly origin: string;
  /** Where uploaded pictures are served, as the panel's policy names it. */
  readonly mediaOrigin: string;
  /** A preview host of the stores domain that answers with a real page, the way the engine's preview host does. */
  readonly previewOrigin: string;
  /** Sends the webhook deliveries that are due and waits (the answers of the addresses are all 200). */
  deliver(): Promise<void>;
  /** The store's public form door, for putting a message in front of the merchant. */
  readonly forms: FormIntake;
  close(): Promise<void>;
}

export async function startPanelRig(): Promise<PanelRig> {
  const name = `arabfy_p_${randomBytes(6).toString('hex')}`;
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
  // Made up for this run: the second step's secrets are sealed with it (spec 18.13).
  const store = createPostgresIdentityStore(db, parseKeyring(`k1:${randomBytes(32).toString('base64')}`, 'k1'));
  const identity = createIdentity({ store, hasher: FAKE_HASHER, mail: NO_MAIL, clock, newId: createUuidV7Generator(clock), random: randomBytes, attempts: DEFAULT_ATTEMPT_POLICY, qr: (text) => qrSvg(text, 200) });
  const stores = createStoresService({
    repository: createPostgresStores(db, clock),
    clock,
    accountEmail: {
      async emailConfirmed(accountId: string): Promise<boolean> {
        const r = await admin.query<{ confirmed: boolean }>('SELECT email_confirmed_at IS NOT NULL AS confirmed FROM accounts WHERE id = $1', [accountId]);
        return r.rows[0]?.confirmed === true;
      },
    },
    accountMfa: { enabledAmong: (ids) => identity.mfaEnabledAmong(ids) },
  });
  const content = createContentService({ repository: createPostgresContent(db), mailer: NO_FORM_MAIL, stores: { resolve: (subdomain) => db.resolveStore(subdomain) }, clock });
  const blobFolder = await mkdtemp(join(tmpdir(), 'panel-blobs-'));
  const media = createMediaService({ repository: createPostgresMedia(db), blobs: createDiskBlobStore(blobFolder), images: createSharpImages(), derivatives: createDiskDerivatives(join(blobFolder, 'derived')), clock });

  // The stores host: pictures are served from media.<stores domain>, a second origin on its own port.
  const base: UrlConfig = { scheme: 'http', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };
  const mediaApp = Fastify({ logger: false });
  installMediaHost(mediaApp, { media, urls: base, storeStatus: async (storeId) => (await stores.storefrontVisibility(storeId))?.status });
  // The stores host also stands in for a preview host (<token>--<store>.<stores domain>): a page of its own, so the
  // customizer's frame has something real to load and a refusal by the panel's policy shows up as a console error.
  mediaApp.get('/', (request, reply) =>
    request.hostname.includes('--') ? reply.type('text/html; charset=utf-8').send('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>preview</title></head><body><h1>preview host</h1></body></html>') : reply.code(404).send('not found'),
  );
  await mediaApp.listen({ host: '127.0.0.1', port: 0 });
  const mediaAddress = mediaApp.server.address();
  if (mediaAddress === null || typeof mediaAddress === 'string') throw new Error('the media host did not get a port');
  const urls: UrlConfig = { ...base, port: mediaAddress.port };
  const catalog = createCatalogService({ repository: createPostgresCatalog(db, clock), media: mediaImagesOf(createPostgresMedia(db), urls), clock });

  await buildPanel();

  // The developers area (spec 18.12), composed as src/main.ts composes it; the webhook addresses are never really reached.
  const orderless = { getOrder: () => Promise.reject(new Error('no orders here')), paymentLedger: () => Promise.reject(new Error('no orders here')), listReturns: () => Promise.reject(new Error('no orders here')) };
  const developers = composeDevelopers({
    db,
    clock,
    keyring: parseKeyring(`test:${randomBytes(32).toString('base64')}`, 'test'),
    orders: orderless,
    catalog,
    fetch: (url) => Promise.resolve({ status: 200, ok: true, url: String(url), contentType: undefined, bytes: new Uint8Array() }),
  });

  const marketing = composeRewards({ db, clock, urls, keyring: parseKeyring(`test:${randomBytes(32).toString('base64')}`, 'test'), mail: { send: () => Promise.resolve() } });
  const server: HttpServer = createHttpServer({
    authenticator: createSessionAuthenticator({ store, clock }),
    storeActors: { actorIn: (principal, storeId) => stores.actorIn(principal, storeId) },
    audit: createPostgresAudit({ db, clock }),
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, CATALOG_MESSAGES, MEDIA_MESSAGES, CONTENT_MESSAGES, NOTIFICATIONS_MESSAGES, ...messagesOf(composeTax({ db, clock }).features), ...messagesOf([developers.feature]), ...messagesOf(marketing.features), CONFIRMATIONS_MESSAGES)),
  });
  installMediaBody(server.app);
  await server.register(compatRoutes({ identity, stores, clock, urls }));
  await server.register(identityRoutes({ identity }));
  await server.register(storeRoutes({ stores }));
  // The team and its invitations, composed as src/compose/staff.ts composes them; the mail is dropped.
  const staff = createStaffService({
    repository: createPostgresInvites(db, clock),
    directory: { emailsOf: (ids) => identity.emailsOf(ids) },
    mailer: { send: () => Promise.resolve() },
    links: { accept: (token) => `http://arabfy.localhost/panel/#/invite/${encodeURIComponent(token)}` },
    accountMfa: { enabledAmong: (ids) => identity.mfaEnabledAmong(ids) },
    clock,
  });
  await server.register(staffRoutes({ staff, roles: stores }));
  await server.register(
    activityRoutes({ activity: createActivityService({ reader: createPostgresActivityReader(db), zoneOf: () => 'Africa/Cairo', people: (_storeId, ids) => identity.emailsOf(ids) }) }),
  );
  await server.register(catalogRoutes({ catalog }));
  await server.register(contentRoutes({ content }));
  await server.register(mediaRoutes({ media, urls }));
  // The panel home's numbers and the general settings, composed as src/main.ts composes them.
  for (const plugin of composePanelHome({ db, stores, urls, clock })) await server.register(plugin);
  // The tax settings and documents, composed as src/main.ts composes them (the product and order screens ask for them).
  for (const plugin of routesOf(composeTax({ db, clock }).features)) await server.register(plugin);
  // The panel's shell asks for the unread count on every screen, as the real server answers it (src/compose/m7.ts).
  await server.register(notificationsRoutes({ notifications: createPostgresNotifications({ db, mailer: createLogMailer(() => undefined), clock }).service }));
  for (const plugin of routesOf([developers.feature])) await server.register(plugin);
  // The pixels, WhatsApp and confirmation routes (spec 18.16), composed as src/main.ts composes them; no app is installed here.
  const pixels = composeMessaging({ db, clock, urls, apps: { resolveApp: () => Promise.resolve(undefined), get: () => Promise.reject(new Error('no apps here')) }, orders: { perform: () => Promise.reject(new Error('no orders here')) }, customers: { customerOfOrder: () => Promise.reject(new Error('no orders here')) } });
  for (const plugin of routesOf(pixels.features)) await server.register(plugin);
  for (const plugin of routesOf(marketing.features)) await server.register(plugin);
  await server.register(merchantPage({ webRoot: WEB_ROOT }));
  await server.register(panelPage({ distRoot: PANEL_DIST, mediaOrigin: mediaOrigin(urls), previewFrameSource: previewFrameSource(urls) }));
  await server.ready();
  await server.app.listen({ host: '127.0.0.1', port: 0 });
  const address = server.app.server.address();
  if (address === null || typeof address === 'string') throw new Error('the panel rig did not get a port');
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    mediaOrigin: mediaOrigin(urls),
    previewOrigin: `${urls.scheme}://aaaaaaaaaaaaaaaaaaaa--shop.${urls.storesDomain}:${String(urls.port)}`,
    forms: content,
    async deliver() {
      await createDispatcher({ db, clock }).runOnce();
      await developers.worker.runDue();
      await developers.worker.drain();
    },
    async close() {
      await server.close();
      await mediaApp.close();
      await db.close();
      await admin.end();
      await dropDatabase(name);
      await rm(blobFolder, { recursive: true, force: true });
    },
  };
}
