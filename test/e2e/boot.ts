// The whole program for the end-to-end browser journey (UI-3): `startApplication` with its real listeners,
// a Postgres of its own, and the studio on the fake engine over a scripted workshop (nothing is paid, no
// container starts). One front port answers both the platform host and every store host, told apart by
// the Host header, so the page, the panel, the storefront and the checkout meet as they will in
// production: several origins of one site, each with the same public port.
//
// The browser image's Node (22) has no `crypto.argon2` (Node 24 has); a stand-in for it is put in place
// BEFORE the program loads, so the real identity module still hashes and checks real passwords, with scrypt
// in this test only.
import { randomBytes, scrypt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { adminClient, adminPool, dropDatabase } from '../support/admin.ts';
import { ScriptedWorkshop } from '../support/workshop-double.ts';

type Argon2 = (algorithm: string, parameters: { readonly message: Buffer; readonly nonce: Buffer; readonly tagLength: number }, done: (error: Error | null, key: Buffer) => void) => void;

const standIn: Argon2 = (_algorithm, parameters, done) => {
  scrypt(parameters.message, parameters.nonce, parameters.tagLength, { N: 1024 }, (error, key) => done(error, key));
};

/** Node's own `crypto` object, the one every importer shares, so a property put on it is seen by the program. */
const nodeCrypto: unknown = createRequire(import.meta.url)('node:crypto');
if (typeof nodeCrypto === 'object' && nodeCrypto !== null && typeof Reflect.get(nodeCrypto, 'argon2') !== 'function') Reflect.set(nodeCrypto, 'argon2', standIn);

const BOOTSTRAP = fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url));

export interface Arabfy {
  /** `http://arabfy.localhost:<port>`: the merchant page and the panel. */
  readonly origin: string;
  readonly port: number;
  /** The stores' domain, as a store host is written after its name: `<name>.stores.localhost`. */
  readonly storesDomain: string;
  /** Superuser pool on the program's database: what an admin's review and an email link do. */
  readonly admin: pg.Pool;
  /** `http://<name>.stores.localhost:<port>`. */
  storeOrigin(subdomain: string): string;
  close(): Promise<void>;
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

export async function bootArabfy(): Promise<Arabfy> {
  // Loaded only now, after the stand-in is in place.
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
  const toolsPort = await freePort();
  const config = loadConfig({
    APP_PORT: '0',
    STOREFRONT_PORT: '0',
    RELAY_PORT: '0',
    TOOLS_PORT: String(toolsPort),
    PUBLIC_SCHEME: 'http',
    PUBLIC_PORT: String(publicPort),
    MEDIA_DIR: `./var/test-media-${name}`,
    OPENROUTER_API_KEY: 'not-a-key',
    OPENROUTER_MODEL: 'test/pinned-model',
    FAL_API_KEY: 'not-a-key',
  });
  let workshops = 0;
  const app = await startApplication(config, {
    studio: {
      seams: {
        engine: createFakeBuildEngine([{ do: 'finish', summary: 'nothing to do' }]),
        workshops: { name: 'scripted', create: () => Promise.resolve(new ScriptedWorkshop(`ws-${String((workshops += 1))}`)) },
        browser: { run: () => Promise.resolve({ available: true, findings: [], pagesChecked: 0 }) },
        runner: { pollMs: 100, heartbeatMs: 300, retryDelayMs: 0 },
      },
      extractRunner: { run: () => Promise.resolve({ ok: false, reason: 'failed' }) },
    },
  });
  const bound = app.listeners.addresses();
  const appPort = bound.find((b) => b.name === 'app')?.port ?? 0;
  const storefrontPort = bound.find((b) => b.name === 'storefront')?.port ?? 0;

  // The one public port: the platform host goes to the application listener, every other host to the storefront's.
  const front: Server = createServer((req, res) => {
    const host = (req.headers.host ?? '').toLowerCase();
    const port = host.startsWith(config.urls.platformDomain) || host.startsWith(`admin.${config.urls.platformDomain}`) ? appPort : storefrontPort;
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
    origin: `http://${config.urls.platformDomain}:${String(publicPort)}`,
    port: publicPort,
    storesDomain: config.urls.storesDomain,
    admin,
    storeOrigin: (subdomain) => `http://${subdomain}.${config.urls.storesDomain}:${String(publicPort)}`,
    async close() {
      front.closeAllConnections();
      await new Promise<void>((resolve) => front.close(() => resolve()));
      await app.stop();
      await admin.end();
      if (savedDatabase === undefined) delete process.env['PGDATABASE'];
      else process.env['PGDATABASE'] = savedDatabase;
      await dropDatabase(name);
    },
  };
}
