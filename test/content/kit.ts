// A server built the way main.ts builds it for the panel and the store host: the
// real identity, stores and content modules on Postgres, the real route plugins,
// asked over HTTP. The mail to the store is a recording double (nothing is
// delivered); the clock is the harness's fixed one.
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import type { Actor } from '../../src/kernel/actor.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { identityRoutes } from '../../src/modules/identity/http/account-routes.ts';
import { createContentService, type ContentDeps, type ContentService, type FormIntake, type FormMail, type FormMailer } from '../../src/modules/content/index.ts';
import { contentRoutes } from '../../src/modules/content/http/content-routes.ts';
import { CONTENT_MESSAGES } from '../../src/modules/content/http/messages.ts';
import { storefrontFormRoutes } from '../../src/modules/content/http/storefront-form-routes.ts';
import { createPostgresContent } from '../../src/modules/content/infra/postgres-content.ts';
import { createStoresService, type StoresService } from '../../src/modules/stores/index.ts';
import { storeRoutes } from '../../src/modules/stores/http/store-routes.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { createPostgresStores } from '../../src/modules/stores/infra/postgres-stores.ts';
import { createHarness, freshIp, openSignups, registerAccount, type Harness, type Registered } from '../identity/kit.ts';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';

export const URLS: UrlConfig = { scheme: 'http', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };

export interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, unknown>>;
}

/** The notices the content module would have mailed, and a switch to make the next one fail. */
export interface MailBox {
  readonly sent: FormMail[];
  failNext: boolean;
}

export interface MerchantStore {
  readonly owner: Registered;
  readonly id: string;
  readonly subdomain: string;
  readonly host: string;
  /** The store's own address in its profile; null when it has none. */
  readonly email: string | null;
  readonly actor: Actor;
}

export interface ContentKit {
  readonly h: Harness;
  readonly stores: StoresService;
  readonly content: ContentService & FormIntake;
  readonly server: HttpServer;
  readonly storefront: FastifyInstance;
  readonly mail: MailBox;
  /** A request to the panel as one signed-in account (or none). */
  call(token: string | undefined, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: object): Promise<Reply>;
  /** A form posted to a store host, as a browser sends it. */
  post(host: string, path: string, fields: Readonly<Record<string, string>>, options?: { readonly ip?: string; readonly headers?: Readonly<Record<string, string>> }): Promise<Reply>;
  /** A new merchant with a store; `email` is the store's own address in its profile (none when null). */
  newStore(options?: { readonly email?: string | null }): Promise<MerchantStore>;
  close(): Promise<void>;
}

let counter = 0;

export async function createContentKit(options: { readonly rate?: ContentDeps['rate'] } = {}): Promise<ContentKit> {
  const h = await createHarness();
  await openSignups(h);
  const stores = createStoresService({
    repository: createPostgresStores(h.td.db, h.clock),
    clock: h.clock,
    accountEmail: { emailConfirmed: (id) => h.identity.isEmailConfirmed(id) },
  });
  const mail: MailBox = { sent: [], failNext: false };
  const mailer: FormMailer = {
    send(message) {
      if (mail.failNext) {
        mail.failNext = false;
        return Promise.reject(new Error('the mail provider is down'));
      }
      mail.sent.push(message);
      return Promise.resolve();
    },
  };
  const content = createContentService({
    repository: createPostgresContent(h.td.db),
    mailer,
    stores: { resolve: (subdomain) => h.td.db.resolveStore(subdomain) },
    clock: h.clock,
    ...(options.rate === undefined ? {} : { rate: options.rate }),
  });

  const server = createHttpServer({
    authenticator: h.identity.authenticator,
    storeActors: stores,
    audit: createPostgresAudit({ db: h.td.db, clock: h.clock }),
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, CONTENT_MESSAGES)),
  });
  await server.register(identityRoutes({ identity: h.identity }));
  await server.register(storeRoutes({ stores }));
  await server.register(contentRoutes({ content }));
  await server.ready();

  const storefront = Fastify({ logger: false, trustProxy: ['127.0.0.1'] });
  await storefront.register(storefrontFormRoutes({ intake: content, urls: URLS }));
  await storefront.ready();

  return {
    h,
    stores,
    content,
    server,
    storefront,
    mail,
    async call(token, method, url, body) {
      const request: InjectOptions = {
        method,
        url,
        headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { payload: body }),
      };
      const response = await server.app.inject(request);
      await new Promise((resolve) => setImmediate(resolve));
      return { status: response.statusCode, body: response.body === '' ? undefined : (JSON.parse(response.body) as unknown), headers: response.headers };
    },
    async post(host, path, fields, postOptions = {}) {
      const response = await storefront.inject({
        method: 'POST',
        url: path,
        headers: { host, 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': postOptions.ip ?? freshIp(), ...postOptions.headers },
        payload: new URLSearchParams(fields).toString(),
        remoteAddress: '127.0.0.1',
      });
      const text = response.body;
      let body: unknown = text;
      if (text.startsWith('{')) body = JSON.parse(text) as unknown;
      return { status: response.statusCode, body, headers: response.headers };
    },
    async newStore(storeOptions = {}) {
      const owner = await registerAccount(h, { ip: freshIp() });
      counter += 1;
      const subdomain = `content-${counter}-${randomUUID().slice(0, 6)}`;
      const created = await stores.createStore(owner.principal, { name: `Shop ${counter}`, subdomain, currency: 'SAR' });
      const email = storeOptions.email === undefined ? `owner-${counter}@shop.test` : storeOptions.email;
      await h.td.admin.query(`INSERT INTO store_profile (store_id, name_ar, name_en, currency, email) VALUES ($1, $2, $3, 'SAR', $4) ON CONFLICT (store_id) DO UPDATE SET name_ar = EXCLUDED.name_ar, name_en = EXCLUDED.name_en, email = EXCLUDED.email`, [created.id, `متجر ${counter}`, `Shop ${counter}`, email]);
      const actor = await stores.actorIn(owner.principal, created.id);
      if (actor === undefined) throw new Error('the owner is an actor in their own store');
      return { owner, id: created.id, subdomain, host: `${subdomain}.${URLS.storesDomain}`, email, actor };
    },
    async close() {
      await storefront.close();
      await server.close();
      await h.td.drop();
    },
  };
}

/** The field definitions of the "branch" type of CNT-1. */
export const BRANCH_FIELDS = [
  { key: 'name', type: 'text', labelAr: 'الاسم', labelEn: 'Name', required: true },
  { key: 'city', type: 'text', labelAr: 'المدينة', labelEn: 'City' },
  { key: 'phone', type: 'text', labelAr: 'الهاتف', labelEn: 'Phone' },
  { key: 'opened_on', type: 'date', labelAr: 'تاريخ الافتتاح', labelEn: 'Opened on' },
  { key: 'is_open', type: 'boolean', labelAr: 'مفتوح', labelEn: 'Open' },
  { key: 'seats', type: 'number', labelAr: 'المقاعد', labelEn: 'Seats' },
  { key: 'photo', type: 'image', labelAr: 'صورة', labelEn: 'Photo' },
  { key: 'tags', type: 'list', itemType: 'text', labelAr: 'وسوم', labelEn: 'Tags' },
  { key: 'featured', type: 'product_ref', labelAr: 'منتج مميز', labelEn: 'Featured product' },
  { key: 'secret', type: 'text', labelAr: 'داخلي', labelEn: 'Internal', hidden: true },
] as const;
