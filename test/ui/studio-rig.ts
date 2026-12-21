// A whole Arabfy in one process for the browser tests of the editor (UI-7, UI-8, UI-11): Postgres of
// its own, the identity and stores use cases, the compat routes with the studio behind them, the
// storefront (store and preview hosts), and the real merchant page. One port answers both the
// platform's host and the stores' hosts, told apart by the Host header, so the page and its preview
// frame meet as they will in production: two origins of one site, both with the port.
//
// The build is the FAKE engine over a scripted workshop and the quiet browser (nothing is paid, no
// container is started); everything around it is real: the job service, the runner, the gate on the
// real renderer, the theme versions, the publisher, the preview tokens and the ledger.
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { systemClock } from '../../src/kernel/clock.ts';
import { createDatabase } from '../../src/kernel/db/index.ts';
import { runMigrations } from '../../src/kernel/db/migrate.ts';
import type { AuditLog } from '../../src/kernel/http/audit.ts';
import { classifyHost, normalizeHostHeader } from '../../src/kernel/http/hosts.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { createHttpServer } from '../../src/kernel/http/server.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { createUuidV7Generator } from '../../src/kernel/ids.ts';
import { legalPages } from '../../src/compose/legal.ts';
import { compatRoutes, installAttachmentBody, merchantPage, previewFrameSource } from '../../src/modules/compat/http/routes.ts';
import { DEFAULT_ATTEMPT_POLICY, createIdentity, createSessionAuthenticator, type MailSender, type PasswordHasher } from '../../src/modules/identity/index.ts';
import { createPostgresIdentityStore } from '../../src/modules/identity/infra/postgres-identity-store.ts';
import { createStoresService } from '../../src/modules/stores/index.ts';
import { createPostgresStores } from '../../src/modules/stores/infra/postgres-stores.ts';
import type { BuildEngine } from '../../src/modules/studio/domain/engine.ts';
import type { Workshop, WorkshopProvider } from '../../src/modules/studio/domain/workshop.ts';
import type { BrowserChecks } from '../../src/modules/themes/application/gate/types.ts';
import { createPreviewTokens } from '../../src/modules/themes/application/preview-token.ts';
import { createStorefront } from '../../src/modules/themes/application/storefront/index.ts';
import { storefrontRoutes } from '../../src/modules/themes/http/storefront-routes.ts';
import { createPostgresPreviewTokenStore } from '../../src/modules/themes/infra/postgres-preview-tokens.ts';
import { createRenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { createPostgresStorefrontPorts } from '../../src/modules/themes/infra/storefront/index.ts';
import type { StudioConfig } from '../../src/config.ts';
import { createStudioRuntime, type StudioRuntime, type StudioSeams } from '../../src/studio-runtime.ts';
import { adminClient, adminPool, dropDatabase } from '../support/admin.ts';
import { ScriptedWorkshop } from '../support/workshop-double.ts';

const BOOTSTRAP = fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url));
export const WEB_ROOT = fileURLToPath(new URL('../../apps/web', import.meta.url));

const QUIET_BROWSER: BrowserChecks = { run: () => Promise.resolve({ available: true, findings: [], pagesChecked: 0 }) };

function fakeHash(password: string): string {
  return `$argon2id$v=19$m=16,t=2,p=1${'a'.repeat(22)}${createHash('sha256').update(password).digest('base64url')}`;
}
const FAKE_HASHER: PasswordHasher = {
  hash: (password) => Promise.resolve(fakeHash(password)),
  verify: (password, stored) => Promise.resolve(stored !== undefined && stored === fakeHash(password)),
};
const NO_MAIL: MailSender = { sendConfirmationCode: () => Promise.resolve() };
const NO_AUDIT: AuditLog = { append: () => Promise.resolve() };

const STUDIO: StudioConfig = {
  openrouterApiKey: 'not-a-key',
  openrouterModel: 'test/pinned-model',
  openrouterBaseUrl: 'http://127.0.0.1:1',
  falApiKey: 'not-a-key',
  capsUsd: { job: 5, accountMonthly: 50, platformDaily: 500 },
};

/** A provider of scripted workshops: nothing starts, the files live in a map. */
function scriptedProvider(): WorkshopProvider {
  let n = 0;
  return { name: 'scripted', create: (): Promise<Workshop> => Promise.resolve(new ScriptedWorkshop(`ws-${String((n += 1))}`)) };
}

/** A value inside a parsed JSON answer, by its keys; undefined when any step is not there. */
export function pick(value: unknown, ...keys: string[]): unknown {
  let here = value;
  for (const key of keys) {
    if (typeof here !== 'object' || here === null) return undefined;
    here = Reflect.get(here, key);
  }
  return here;
}

/** Asks until the answer is truthy (a beforeAll cannot use expect.poll). */
export async function until<T>(ask: () => Promise<T | undefined | false>, timeoutMs = 90_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const answer = await ask();
    if (answer !== undefined && answer !== false) return answer;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

export const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

export interface StudioRigOptions {
  readonly engine: BuildEngine;
  readonly previewIdleMs?: number;
  readonly runner?: StudioSeams['runner'];
}

export interface Merchant {
  readonly token: string;
  readonly projectId: string;
  readonly subdomain: string;
}

export interface StudioRig {
  /** `http://arabfy.localhost:<port>`: where the merchant's page is. */
  readonly origin: string;
  readonly urls: UrlConfig;
  readonly runtime: StudioRuntime;
  /** An account, a signed-in session and a store. */
  merchant(email: string, projectName?: string): Promise<Merchant>;
  /** Puts a store in a standing (the review that approves it is not what these tests are about). */
  setStoreStatus(projectId: string, status: 'active' | 'pending_review'): Promise<void>;
  /** A raw request to the platform host, with the merchant's session. */
  api(merchant: Merchant, method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }>;
  /** Every request the storefront side answered, `host path`. */
  readonly storefrontRequests: string[];
  /** How many preview tokens the store has been given so far. */
  previewTokens(storeId: string): Promise<number>;
  /** One request to a store or preview host. */
  store(host: string, path: string): Promise<{ status: number; text: string }>;
  close(): Promise<void>;
}

export async function startStudioRig(options: StudioRigOptions): Promise<StudioRig> {
  const name = `arabfy_u_${randomBytes(6).toString('hex')}`;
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
  // The render workers read the store's data through the program's settings: point them at this database.
  const previousDatabase = process.env['PGDATABASE'];
  process.env['PGDATABASE'] = name;

  // The port first: every address the program writes carries it.
  let platform: ((req: http.IncomingMessage, res: http.ServerResponse) => void) | undefined;
  let stores: typeof platform;
  const urlsBase = { scheme: 'http', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' } as const;
  const storefrontRequests: string[] = [];
  const front = http.createServer((req, res) => {
    const kind = classifyHost(normalizeHostHeader(req.headers.host), urlsBase).kind;
    const target = kind === 'platform' ? platform : stores;
    if (kind !== 'platform') storefrontRequests.push(`${req.headers.host ?? ''} ${req.url ?? ''}`);
    if (target === undefined) {
      res.writeHead(404).end();
      return;
    }
    target(req, res);
  });
  await new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve));
  const address = front.address();
  if (address === null || typeof address === 'string') throw new Error('the rig did not get a port');
  const urls: UrlConfig = { ...urlsBase, port: address.port };

  const db = createDatabase({ database: name });
  const clock = systemClock;
  const identityStore = createPostgresIdentityStore(db);
  const identity = createIdentity({ store: identityStore, hasher: FAKE_HASHER, mail: NO_MAIL, clock, newId: createUuidV7Generator(clock), random: randomBytes, attempts: DEFAULT_ATTEMPT_POLICY });
  const accountEmail = {
    async emailConfirmed(accountId: string): Promise<boolean> {
      const r = await admin.query<{ confirmed: boolean }>('SELECT email_confirmed_at IS NOT NULL AS confirmed FROM accounts WHERE id = $1', [accountId]);
      return r.rows[0]?.confirmed === true;
    },
  };
  const storesService = createStoresService({ repository: createPostgresStores(db, clock), clock, accountEmail });
  const renderer = createRenderPool({ size: 2 });
  await renderer.ready();
  const runtime = createStudioRuntime({
    studio: STUDIO,
    db,
    renderer,
    urls,
    ports: { relay: 8080, tools: 8081 },
    clock,
    seams: { engine: options.engine, workshops: scriptedProvider(), browser: QUIET_BROWSER, runner: { pollMs: 100, heartbeatMs: 200, retryDelayMs: 0, ...options.runner }, ...(options.previewIdleMs === undefined ? {} : { previewIdleMs: options.previewIdleMs }) },
  });

  const server = createHttpServer({
    authenticator: createSessionAuthenticator({ store: identityStore, clock }),
    storeActors: { actorIn: (principal, storeId) => storesService.actorIn(principal, storeId) },
    audit: NO_AUDIT,
    messages: createMessageCatalog(KERNEL_MESSAGES),
  });
  installAttachmentBody(server.app);
  await server.register(compatRoutes({ identity, stores: storesService, clock, urls, studio: runtime.studio }, { pollMs: 150, keepAliveMs: 5000 }));
  await server.register(merchantPage({ webRoot: WEB_ROOT, frameSources: [previewFrameSource(urls)] }));
  await server.register(legalPages(urls));
  await server.ready();
  platform = (req, res) => server.app.routing(req, res);

  const storefront = createStorefront({
    urls,
    ...createPostgresStorefrontPorts(db),
    previews: createPreviewTokens({ store: createPostgresPreviewTokenStore(db), clock }),
    renderer,
    log: { error: () => undefined },
  });
  const storeApp = Fastify({ logger: false });
  await storeApp.register(storefrontRoutes({ storefront, urls }));
  await storeApp.ready();
  stores = (req, res) => storeApp.routing(req, res);

  runtime.start();
  const origin = `http://${urls.platformDomain}:${String(urls.port)}`;

  /** One request to the one port, as a browser would send it to `host` (undici ignores a Host header, so this is node:http). */
  function request(host: string, method: string, path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const call = http.request({ host: '127.0.0.1', port: urls.port, method, path, headers: { ...headers, host } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      });
      call.on('error', reject);
      call.end(body);
    });
  }

  async function api(merchant: Pick<Merchant, 'token'>, method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    const reply = await request(`${urls.platformDomain}:${String(urls.port)}`, method, path, {
      ...(merchant.token === '' ? {} : { authorization: `Bearer ${merchant.token}` }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    }, body === undefined ? undefined : JSON.stringify(body));
    return { status: reply.status, body: reply.text === '' ? undefined : (JSON.parse(reply.text) as unknown) };
  }

  return {
    origin,
    urls,
    runtime,
    storefrontRequests,
    api,
    async previewTokens(storeId) {
      return Number((await admin.query<{ n: string }>('SELECT count(*)::text AS n FROM preview_tokens WHERE store_id = $1', [storeId])).rows[0]?.n ?? '0');
    },
    store: (host, path) => request(`${host}:${String(urls.port)}`, 'GET', path, {}),
    async setStoreStatus(projectId, status) {
      await admin.query('UPDATE stores SET status = $1 WHERE id = $2', [status, projectId]);
    },
    async merchant(email, projectName = 'متجر العطور') {
      const registered = await api({ token: '' }, 'POST', '/api/auth/register', { email, password: 'correct horse battery' });
      const token = textOf(pick(registered.body, 'sessionToken'));
      const made = await api({ token }, 'POST', '/api/projects', { name: projectName });
      const projectId = textOf(pick(made.body, 'project', 'projectId'));
      if (projectId === '' || token === '') throw new Error(`the rig could not make a merchant: ${JSON.stringify([registered.body, made.body])}`);
      const row = await admin.query<{ subdomain: string }>('SELECT subdomain FROM stores WHERE id = $1', [projectId]);
      const subdomain = row.rows[0]?.subdomain ?? '';
      // A store answers on its own address once it is active; the review that makes it so is not what these tests are about.
      await admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [projectId]);
      return { token, projectId, subdomain };
    },
    async close() {
      await runtime.stop();
      await server.close();
      await storeApp.close();
      await new Promise<void>((resolve) => front.close(() => resolve()));
      await renderer.close();
      await db.close();
      await admin.end();
      if (previousDatabase === undefined) delete process.env['PGDATABASE'];
      else process.env['PGDATABASE'] = previousDatabase;
      await dropDatabase(name);
    },
  };
}
