// The whole program for the end-to-end browser journey (UI-3): `startApplication` with its real listeners,
// a Postgres of its own, and the studio on the fake engine over a scripted workshop (nothing is paid, no
// container starts). One front port answers both the platform host and every store host, told apart by
// the Host header, so the page, the panel, the storefront and the checkout meet as they will in
// production: several origins of one site, each with the same public port.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { adminClient, adminPool, dropDatabase } from '../support/admin.ts';
import { ScriptedWorkshop } from '../support/workshop-double.ts';
import { createTestBucket, type TestBucket } from '../support/object-store.ts';
import type { Application } from '../../src/main.ts';
import type { FakeBuildEngine, FakeScript } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';

const BOOTSTRAP = fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url));

export interface Arabfy {
  /** `http://arabfy.localhost:<port>`: the merchant page and the panel. */
  readonly origin: string;
  readonly port: number;
  /** The stores' domain, as a store host is written after its name: `<name>.stores.localhost`. */
  readonly storesDomain: string;
  /** Superuser pool on the program's database: what an admin's review and an email link do. */
  readonly admin: pg.Pool;
  /** The build engine the studio runs on: its `runs` are what the merchant asked for, in order. */
  readonly engine: FakeBuildEngine;
  /** `http://<name>.stores.localhost:<port>`. */
  storeOrigin(subdomain: string): string;
  /** How many requests each instance has served, by index. */
  served(): readonly number[];
  /** Takes instance `index` out of rotation (what a balancer does once /readyz fails), then stops it: the requests in flight finish. */
  stopInstance(index: number): Promise<void>;
  close(): Promise<void>;
}

export interface BootOptions {
  readonly liveMs?: number;
  /** How many copies of the program run on the one database, the front port alternating between them per request (default 1). More than one keeps media in S3 (MinIO): a disk is not shared. */
  readonly instances?: number;
}

interface Instance {
  readonly app: Application;
  readonly appPort: number;
  readonly storefrontPort: number;
  inRotation: boolean;
  stopped: boolean;
  hits: number;
}

/** The settings that point the program's media at `bucket` on the MinIO of docker-compose.yml. */
function s3Environment(bucket: TestBucket): Record<string, string> {
  const { endpoint, region, bucket: name, accessKeyId, secretAccessKey } = bucket.settings;
  return { MEDIA_BACKEND: 's3', S3_ENDPOINT: endpoint, S3_REGION: region, S3_BUCKET: name, S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey, S3_FORCE_PATH_STYLE: 'true' };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (address === null || typeof address === 'string' ? reject(new Error('no port')) : resolve(address.port)));
    });
  });
}

/** `script` is what the fake engine plays for each run (default: finish at once); a function of the run's input chooses by the merchant's words. */
export async function bootArabfy(script: FakeScript = [{ do: 'finish', summary: 'nothing to do' }], options: BootOptions = {}): Promise<Arabfy> {
  const { loadConfig } = await import('../../src/config.ts');
  const { startApplication } = await import('../../src/main.ts');
  const { runMigrations } = await import('../../src/kernel/db/migrate.ts');
  const { createFakeBuildEngine } = await import('../../src/modules/studio/infra/engine/fake/fake-engine.ts');

  const name = `arabfy_e_${randomBytes(6).toString('hex')}`;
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
  // The program opens its own pools from the environment: point them at this database.
  const savedDatabase = process.env['PGDATABASE'];
  process.env['PGDATABASE'] = name;

  const publicPort = await freePort();
  const count = options.instances ?? 1;
  const bucket: TestBucket | undefined = count > 1 ? await createTestBucket() : undefined;
  const media = bucket === undefined ? { MEDIA_DIR: `./var/test-media-${name}` } : s3Environment(bucket);
  const environment = (index: number, toolsPort: number): Record<string, string> => ({
    APP_PORT: '0',
    STOREFRONT_PORT: '0',
    RELAY_PORT: '0',
    TOOLS_PORT: String(toolsPort),
    ARABFY_INSTANCE: `instance-${String(index)}`,
    PUBLIC_SCHEME: 'http',
    PUBLIC_PORT: String(publicPort),
    ...media,
    OPENROUTER_API_KEY: 'not-a-key',
    OPENROUTER_MODEL: 'test/pinned-model',
    FAL_API_KEY: 'not-a-key',
  });
  let workshops = 0;
  const engine = createFakeBuildEngine(script);
  const running: Instance[] = [];
  for (let index = 0; index < count; index += 1) {
    const app = await startApplication(loadConfig(environment(index, await freePort())), {
      studio: {
        seams: {
          engine,
          workshops: { name: 'scripted', create: () => Promise.resolve(new ScriptedWorkshop(`ws-${String((workshops += 1))}`)) },
          browser: { run: () => Promise.resolve({ available: true, findings: [], pagesChecked: 0 }) },
          runner: { pollMs: 100, heartbeatMs: 300, retryDelayMs: 0 },
          ...(options.liveMs === undefined ? {} : { liveMs: options.liveMs }),
        },
        extractRunner: { run: () => Promise.resolve({ ok: false, reason: 'failed' }) },
      },
    });
    const bound = app.listeners.addresses();
    running.push({ app, appPort: bound.find((b) => b.name === 'app')?.port ?? 0, storefrontPort: bound.find((b) => b.name === 'storefront')?.port ?? 0, inRotation: true, stopped: false, hits: 0 });
  }
  const { urls } = loadConfig(environment(0, 0));

  // The one public port: the platform host goes to an application listener, every other host to a storefront's, and
  // each request to the next instance in rotation, as a balancer with no stickiness does.
  let turn = 0;
  const front: Server = createServer((req, res) => {
    const live = running.filter((instance) => instance.inRotation);
    const chosen = live[turn % live.length];
    turn += 1;
    if (chosen === undefined) {
      res.writeHead(503).end();
      return;
    }
    chosen.hits += 1;
    const host = (req.headers.host ?? '').toLowerCase();
    const port = host.startsWith(urls.platformDomain) || host.startsWith(`admin.${urls.platformDomain}`) ? chosen.appPort : chosen.storefrontPort;
    // Production is https, where the cart's `__Host-` cookie (Secure) is kept; Chromium keeps no Secure cookie of
    // an http page, not even a `.localhost` one. This front stands where the TLS end stands: the browser
    // sees an ordinary cookie, the program sees its own `__Host-` one, byte for byte.
    const headers = { ...req.headers };
    if (headers.cookie !== undefined) headers.cookie = headers.cookie.replaceAll('hostcookie-', '__Host-');
    const upstream = httpRequest({ host: '127.0.0.1', port, method: req.method, path: req.url, headers, agent: false }, (answer) => {
      const out = { ...answer.headers };
      const cookies = answer.headers['set-cookie'];
      if (cookies !== undefined) out['set-cookie'] = cookies.map((line) => line.replace(/^__Host-/u, 'hostcookie-').replace(/;\s*Secure/iu, ''));
      res.writeHead(answer.statusCode ?? 502, out);
      answer.pipe(res);
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    // A browser that goes away (a stream it held open) takes the upstream call with it, or the program could not stop.
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => front.listen(publicPort, '127.0.0.1', resolve));

  return {
    origin: `http://${urls.platformDomain}:${String(publicPort)}`,
    port: publicPort,
    storesDomain: urls.storesDomain,
    admin,
    engine,
    served: () => running.map((instance) => instance.hits),
    async stopInstance(index) {
      const instance = running[index];
      if (instance === undefined) throw new Error(`no instance ${String(index)}`);
      instance.inRotation = false;
      instance.app.beginDrain();
      await instance.app.stop();
      instance.stopped = true;
    },
    storeOrigin: (subdomain) => `http://${subdomain}.${urls.storesDomain}:${String(publicPort)}`,
    async close() {
      front.closeAllConnections();
      await new Promise<void>((resolve) => front.close(() => resolve()));
      for (const instance of running) if (!instance.stopped) await instance.app.stop();
      await bucket?.drop();
      await admin.end();
      if (savedDatabase === undefined) delete process.env['PGDATABASE'];
      else process.env['PGDATABASE'] = savedDatabase;
      await dropDatabase(name);
    },
  };
}
