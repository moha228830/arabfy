// The program's settings, read from the environment once at start and checked
// with zod (spec 5, 12.3). A bad value stops the program before it opens a port.
// Secrets (provider keys, database passwords) are read here or by the database
// kernel from the environment; they never have a default.
import { hostname } from 'node:os';
import { z } from 'zod';
import { checkBindings, type ListenerPlan } from './kernel/http/binding.ts';
import { type Indexing } from './kernel/http/indexing.ts';
import { hasControl, isMailbox } from './kernel/mail/http-mail.ts';
import { parseTrustProxy } from './kernel/http/trust-proxy.ts';
import { parseKeyring, type Keyring } from './kernel/secrets/keyring.ts';
import type { UrlConfig } from './kernel/http/urls.ts';
import type { S3Settings } from './modules/media/index.ts';

const port = z.coerce.number().int().min(0).max(65_535);
const usd = z.coerce.number().positive().max(1_000_000);
const text = z.string().trim().min(1);

/** What one process of the one image does (spec 18.1): the two public listeners (web), the jobs and the workshop doors (worker), or all of it. */
export const ROLES = ['web', 'worker', 'all'] as const;
export type Role = (typeof ROLES)[number];

/** Whether a process of this role runs the periodic jobs, the studio's worker and the relay and tool door. */
export const runsJobs = (role: Role): boolean => role !== 'web';
/** Whether a process of this role opens the app and the storefront. */
export const servesPublic = (role: Role): boolean => role !== 'worker';


const Env = z.object({
  /** Which part of the program this process runs (see ROLES). The default runs everything: the trial and the tests. */
  ARABFY_ROLE: z.enum(ROLES).default('all'),
  /** Names this copy in the database's connection list, the logs and the lease table. Default the host name. */
  ARABFY_INSTANCE: text.optional(),
  /** After SIGTERM the program says it is not ready, waits this long for the balancer to stop sending, then closes. */
  ARABFY_DRAIN_MS: z.coerce.number().int().min(0).max(25000).default(10000),
  /** After SIGTERM the process exits at the latest after this long, whatever is still running (spec 18.1: 30 s). */
  ARABFY_FORCE_EXIT_MS: z.coerce.number().int().min(100).max(120000).default(30000),
  PLATFORM_DOMAIN: text.default('arabfy.localhost'),
  STORES_DOMAIN: text.default('stores.localhost'),
  PUBLIC_SCHEME: z.enum(['http', 'https']).default('https'),
  PUBLIC_PORT: port.optional(),
  /** The program's address on the core network, or loopback. Never a wildcard. */
  CORE_ADDRESS: text.default('127.0.0.1'),
  /** The program's address on the workshop network. Only the relay and the tool door bind it. */
  WORKSHOP_ADDRESS: text.default('127.0.0.1'),
  APP_PORT: port.default(8080),
  STOREFRONT_PORT: port.default(8081),
  RELAY_PORT: port.default(8090),
  TOOLS_PORT: port.default(8091),
  /** The internal port /metrics answers on (spec 18.1). Never a public listener: the proxy does not forward it. Absent: no metrics listener. */
  METRICS_PORT: port.optional(),
  /** This copy's name in every request line, so a line says which of the running copies wrote it. Default: the machine's name. */
  /** Where the build workshops and the file-extraction workshops run: a local Docker container, or an E2B sandbox (spec 4.3, 5.4). */
  WORKSHOP_PROVIDER: z.enum(['docker', 'e2b']).default('docker'),
  /** With e2b: the listener the reverse proxy forwards https://<platform host>/_workshop/ to, so a sandbox on the internet reaches the relay and the tool door. Bound to the core address. */
  WORKSHOP_GATEWAY_PORT: port.default(8092),
  /** The E2B account's key, for the program only; never placed in a sandbox. Required with e2b. */
  E2B_API_KEY: text.optional(),
  /** The E2B template of the build workshop (e2b/workshop). Required with e2b. */
  E2B_WORKSHOP_TEMPLATE: text.optional(),
  /** The E2B template of the extraction workshop (e2b/extract). Required with e2b. */
  E2B_EXTRACT_TEMPLATE: text.optional(),
  /** The platform's public https origin the sandboxes reach the doors at, e.g. https://arabfy.example. No path. Required with e2b. */
  WORKSHOP_PUBLIC_BASE_URL: text.optional(),
  OPENROUTER_API_KEY: text.optional(),
  OPENROUTER_MODEL: text.optional(),
  OPENROUTER_BASE_URL: z.url().default('https://openrouter.ai/api/v1'),
  FAL_API_KEY: text.optional(),
  JOB_CAP_USD: usd.default(2),
  ACCOUNT_MONTHLY_CAP_USD: usd.default(60),
  PLATFORM_DAILY_CAP_USD: usd.default(1000),
  /** Settings that read differently in production. Only `production` changes anything. */
  NODE_ENV: z.string().optional(),
  /** Keeps the hash of a requester's address from being a lookup table of addresses (spec 13.3). Required in production. */
  SOURCE_SALT: z.string().min(16).optional(),
  /** Serve the sample store's pictures (development only). */
  SAMPLE_MEDIA: z.enum(['0', '1']).default('0'),
  /** The folder uploaded pictures and fonts are kept in (spec 4.1). Relative paths are from the working directory. */
  MEDIA_DIR: text.default('./var/media'),
  /** Where pictures and fonts are kept: `disk` (MEDIA_DIR, one machine, development) or `s3` (an S3-compatible bucket every instance shares; spec 18.1). */
  MEDIA_BACKEND: z.enum(['disk', 's3']).default('disk'),
  /** With s3: the service's endpoint, e.g. https://<account>.r2.cloudflarestorage.com or http://minio:9000. */
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: text.default('auto'),
  S3_BUCKET: text.optional(),
  /** With s3: the access key id. */
  S3_ACCESS_KEY_ID: text.optional(),
  /** With s3: the secret key. Never logged. */
  S3_SECRET_ACCESS_KEY: text.optional(),
  /** `true` for MinIO (the bucket in the path); `false` for R2. */
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('false'),
  /** How mail leaves the program (identity, notifications and the stores' form notices all use it): `log` writes who it was for and delivers nothing; `http` posts to MAIL_URL. */
  MAIL_TRANSPORT: z.enum(['log', 'http']).default('log'),
  /** The provider's endpoint when MAIL_TRANSPORT=http: https, no user or password in it. */
  MAIL_URL: z.string().optional(),
  /** The provider's key (a secret), sent as a bearer token. Use a key of this program's own. */
  MAIL_KEY: z.string().optional(),
  /** The one mailbox mail is sent from, for example no-reply@example.com: no name, no list. */
  MAIL_FROM: z.string().optional(),
  /** The keys that seal the secrets stores give the platform (SEC-16), as `id:base64` pairs of 32-byte keys separated by commas, kept outside the database. Never logged. Several during a rotation. Needs SECRETS_ACTIVE_KEY_ID. */
  SECRETS_KEYS: z.string().optional(),
  /** The id, in SECRETS_KEYS, of the key that seals new values; the others only open older ones. */
  SECRETS_ACTIVE_KEY_ID: z.string().optional(),
  /** `off` on the closed trial: every page answers noindex, nofollow and /robots.txt disallows all. */
  INDEXING: z.enum(['on', 'off']).default('on'),
  /** Off by default. Otherwise the reverse proxies' addresses or CIDRs, comma-separated; never "true" or a network of everyone. */
  /** How many pages one store may have rendered per second before ITS visitors are told to wait (spec 16, fair use). Pages the page cache answers are not counted. */
  STORE_RENDERS_PER_SECOND: z.coerce.number().int().min(1).max(100_000).default(60),
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((value, ctx) => {
      try {
        return parseTrustProxy(value);
      } catch (error) {
        ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'invalid' });
        return z.NEVER;
      }
    }),
});

export interface StudioConfig {
  readonly openrouterApiKey: string;
  readonly openrouterModel: string;
  readonly openrouterBaseUrl: string;
  readonly falApiKey: string;
  readonly capsUsd: { readonly job: number; readonly accountMonthly: number; readonly platformDaily: number };
}

/** Where workshops run. With e2b, everything it needs is here or the program does not start. */
export type WorkshopConfig =
  | { readonly provider: 'docker' }
  | {
      readonly provider: 'e2b';
      readonly apiKey: string;
      readonly workshopTemplate: string;
      readonly extractTemplate: string;
      /** An origin with no trailing slash. */
      readonly publicBaseUrl: string;
    };

export interface AppConfig {
  readonly role: Role;
  readonly instance: string;
  readonly drainMs: number;
  readonly forceExitMs: number;
  readonly urls: UrlConfig;
  readonly coreAddress: string;
  readonly workshopAddress: string;
  readonly ports: { readonly app: number; readonly storefront: number; readonly relay: number; readonly tools: number; readonly gateway: number; readonly metrics: number | undefined };
  readonly workshop: WorkshopConfig;
  /** Present only when the keys of the relay and the image provider are all given. */
  readonly studio: StudioConfig | undefined;
  readonly sampleMedia: boolean;
  readonly media: MediaConfig;
  readonly mail: MailConfig;
  /** The keys that seal stored secrets (stores' credentials, the admins' second step). Absent in production until SECRETS_KEYS is set. */
  readonly secrets: Keyring | undefined;
  /** `off` keeps every page out of search engines (the closed trial). */
  readonly indexing: Indexing;
  /** The proxies whose X-Forwarded-For is believed, so request.ip is the client; undefined = none. */
  readonly trustProxy: readonly string[] | undefined;
  /** The secret salt of the hash that tells one requester of a service from another. */
  readonly sourceSalt: string;
  /** The fair-use caps (spec 16): one number for every store, whatever its plan. */
  readonly fairUse: { readonly storeRendersPerSecond: number };
}

/** A development default is public knowledge, so production refuses to start on it. */
const DEV_SOURCE_SALT = 'arabfy-development-source-salt';

function sourceSaltOf(env: z.infer<typeof Env>): string {
  if (env.SOURCE_SALT !== undefined) return env.SOURCE_SALT;
  if (env.NODE_ENV === 'production') throw new Error('invalid configuration: SOURCE_SALT is required in production (at least 16 characters)');
  return DEV_SOURCE_SALT;
}

/** Where the files of pictures live: a folder (development) or a bucket (the key pair stays in this object and out of logs). */
export type MediaConfig = { readonly backend: 'disk'; readonly dir: string } | { readonly backend: 's3'; readonly s3: S3Settings };

export type MailConfig = { readonly transport: 'log' } | { readonly transport: 'http'; readonly url: string; readonly key: string; readonly from: string };

const invalid = (name: string, why: string): Error => new Error(`invalid configuration: ${name} ${why}`);

/** The http transport needs all three variables, whatever NODE_ENV says. A message names a variable, never its value. */
function mailOf(env: z.infer<typeof Env>): MailConfig {
  if (env.MAIL_TRANSPORT === 'log') return { transport: 'log' };
  const { MAIL_URL: url, MAIL_KEY: key, MAIL_FROM: from } = env;
  if (url === undefined || url === '') throw invalid('MAIL_URL', 'is required when MAIL_TRANSPORT=http');
  if (key === undefined || key === '') throw invalid('MAIL_KEY', 'is required when MAIL_TRANSPORT=http');
  if (from === undefined || from === '') throw invalid('MAIL_FROM', 'is required when MAIL_TRANSPORT=http');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw invalid('MAIL_URL', 'is not a URL');
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || parsed.hash !== '' || url !== url.trim() || hasControl(url) || /\s/u.test(url)) {
    throw invalid('MAIL_URL', 'must be https, with no user, password, fragment or space');
  }
  if (key !== key.trim() || key.length > 4096 || hasControl(key)) throw invalid('MAIL_KEY', 'is not a plain token');
  if (!isMailbox(from)) throw invalid('MAIL_FROM', 'must be one plain mailbox');
  return { transport: 'http', url: parsed.href, key, from };
}

function mediaOf(env: z.infer<typeof Env>): MediaConfig {
  if (env.MEDIA_BACKEND === 'disk') return { backend: 'disk', dir: env.MEDIA_DIR };
  const { S3_ENDPOINT: endpoint, S3_BUCKET: bucket, S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (endpoint === undefined || bucket === undefined || accessKeyId === undefined || secretAccessKey === undefined) {
    const missing = [['S3_ENDPOINT', endpoint], ['S3_BUCKET', bucket], ['S3_ACCESS_KEY_ID', accessKeyId], ['S3_SECRET_ACCESS_KEY', secretAccessKey]].filter(([, value]) => value === undefined).map(([name]) => name);
    throw new Error(`invalid configuration: MEDIA_BACKEND=s3 needs ${missing.join(', ')}`);
  }
  return { backend: 's3', s3: { endpoint, region: env.S3_REGION, bucket, accessKeyId, secretAccessKey, forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true' } };
}

function workshopOf(env: z.infer<typeof Env>): WorkshopConfig {
  if (env.WORKSHOP_PROVIDER === 'docker') return { provider: 'docker' };
  const { E2B_API_KEY: apiKey, E2B_WORKSHOP_TEMPLATE: workshopTemplate, E2B_EXTRACT_TEMPLATE: extractTemplate, WORKSHOP_PUBLIC_BASE_URL: base } = env;
  const given: readonly (readonly [string, string | undefined])[] = [['E2B_API_KEY', apiKey], ['E2B_WORKSHOP_TEMPLATE', workshopTemplate], ['E2B_EXTRACT_TEMPLATE', extractTemplate], ['WORKSHOP_PUBLIC_BASE_URL', base]];
  const missing = given.filter(([, value]) => value === undefined).map(([name]) => name);
  if (apiKey === undefined || workshopTemplate === undefined || extractTemplate === undefined || base === undefined) {
    throw new Error(`invalid configuration: WORKSHOP_PROVIDER=e2b needs ${missing.join(', ')}`);
  }
  return { provider: 'e2b', apiKey, workshopTemplate, extractTemplate, publicBaseUrl: publicBaseOf(env, base) };
}

/** The sandboxes send a job token to this address: https in production, the platform's own host, never a store's. */
function publicBaseOf(env: z.infer<typeof Env>, base: string): string {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new Error('invalid configuration: WORKSHOP_PUBLIC_BASE_URL is not a url');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '' || url.username !== '') {
    throw new Error('invalid configuration: WORKSHOP_PUBLIC_BASE_URL is an origin only (no path, query or user)');
  }
  if (env.NODE_ENV === 'production' && url.protocol !== 'https:') throw new Error('invalid configuration: WORKSHOP_PUBLIC_BASE_URL must be https in production');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('invalid configuration: WORKSHOP_PUBLIC_BASE_URL must be http or https');
  const host = url.hostname;
  if (host === env.STORES_DOMAIN || host.endsWith(`.${env.STORES_DOMAIN}`) || host === `admin.${env.PLATFORM_DOMAIN}`) {
    throw new Error('invalid configuration: WORKSHOP_PUBLIC_BASE_URL must not be a store host, the stores domain or the admin host');
  }
  return url.origin;
}

/** A development key is public knowledge, so production refuses to run on it: without SECRETS_KEYS it has none, and an admin cannot enrol. */
const DEV_SECRETS_KEY = Buffer.from('arabfy-development-secrets-key-32').subarray(0, 32).toString('base64');

function secretsOf(env: z.infer<typeof Env>): Keyring | undefined {
  const { SECRETS_KEYS: keys, SECRETS_ACTIVE_KEY_ID: activeId } = env;
  if (keys === undefined && activeId === undefined) return env.NODE_ENV === 'production' ? undefined : parseKeyring(`development:${DEV_SECRETS_KEY}`, 'development');
  if (keys === undefined || activeId === undefined) throw new Error('invalid configuration: SECRETS_KEYS and SECRETS_ACTIVE_KEY_ID are given together or not at all');
  try {
    return parseKeyring(keys, activeId);
  } catch (error) {
    throw new Error(`invalid configuration: ${error instanceof Error ? error.message : 'secrets keys'}`, { cause: error });
  }
}

function studioOf(env: z.infer<typeof Env>): StudioConfig | undefined {
  const given = [env.OPENROUTER_API_KEY, env.OPENROUTER_MODEL, env.FAL_API_KEY];
  if (given.every((v) => v === undefined)) return undefined;
  const [key, model, fal] = given;
  if (key === undefined || model === undefined || fal === undefined) {
    throw new Error('the studio needs OPENROUTER_API_KEY, OPENROUTER_MODEL and FAL_API_KEY together; some are missing');
  }
  return {
    openrouterApiKey: key,
    openrouterModel: model,
    openrouterBaseUrl: env.OPENROUTER_BASE_URL,
    falApiKey: fal,
    capsUsd: { job: env.JOB_CAP_USD, accountMonthly: env.ACCOUNT_MONTHLY_CAP_USD, platformDaily: env.PLATFORM_DAILY_CAP_USD },
  };
}

/** Every listener this process will open: its role decides which. The relay and the tool door exist only with the studio. */
export function listenerPlans(config: AppConfig): ListenerPlan[] {
  const plans: ListenerPlan[] = [];
  if (servesPublic(config.role)) {
    plans.push(
      { name: 'app', role: 'core', host: config.coreAddress, port: config.ports.app },
      { name: 'storefront', role: 'core', host: config.coreAddress, port: config.ports.storefront },
    );
  }
  // Every process has its own metrics door: a worker is watched as much as a web process.
  if (config.ports.metrics !== undefined) plans.push({ name: 'metrics', role: 'core', host: config.coreAddress, port: config.ports.metrics });
  // The doors of the workshops belong with the worker that builds through them.
  if (config.studio !== undefined && runsJobs(config.role)) {
    plans.push(
      { name: 'relay', role: 'workshop', host: config.workshopAddress, port: config.ports.relay },
      { name: 'tools', role: 'workshop', host: config.workshopAddress, port: config.ports.tools },
    );
    // E2B workshops are on the internet: the proxy forwards /_workshop/ to this core listener, not to the workshop address.
    if (config.workshop.provider === 'e2b') plans.push({ name: 'workshop-gateway', role: 'core', host: config.coreAddress, port: config.ports.gateway });
  }
  return plans;
}

/** The passwords of the database's owners (the migrator role owns the tables; the superuser owns everything). The
 * running program never needs them, and holding them would let any flaw in it lift row-level security for every store:
 * only the one-off tools get them. A message names the variable, never its value. */
const OWNER_CREDENTIALS = ['ARABFY_MIGRATOR_PASSWORD', 'ARABFY_ADMIN_PASSWORD', 'POSTGRES_PASSWORD'] as const;

/** Refuses to start the program in production while its environment holds an owner's password. */
export function refuseOwnerCredentials(env: Readonly<Record<string, string | undefined>>): void {
  if (env['NODE_ENV'] !== 'production') return;
  const held = OWNER_CREDENTIALS.filter((name) => (env[name] ?? '') !== '');
  if (held.length > 0) throw new Error(`invalid configuration: the program must not hold ${held.join(', ')} (only the one-off tools do)`);
}

export function loadConfig(env: Readonly<Record<string, string | undefined>>): AppConfig {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    throw new Error(`invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const e = parsed.data;
  const config: AppConfig = {
    role: e.ARABFY_ROLE,
    instance: e.ARABFY_INSTANCE ?? hostname(),
    drainMs: e.ARABFY_DRAIN_MS,
    forceExitMs: e.ARABFY_FORCE_EXIT_MS,
    urls: { scheme: e.PUBLIC_SCHEME, platformDomain: e.PLATFORM_DOMAIN, storesDomain: e.STORES_DOMAIN, ...(e.PUBLIC_PORT === undefined ? {} : { port: e.PUBLIC_PORT }) },
    coreAddress: e.CORE_ADDRESS,
    workshopAddress: e.WORKSHOP_ADDRESS,
    ports: { app: e.APP_PORT, storefront: e.STOREFRONT_PORT, relay: e.RELAY_PORT, tools: e.TOOLS_PORT, gateway: e.WORKSHOP_GATEWAY_PORT, metrics: e.METRICS_PORT },
    workshop: workshopOf(e),
    studio: studioOf(e),
    sampleMedia: e.SAMPLE_MEDIA === '1',
    media: mediaOf(e),
    mail: mailOf(e),
    secrets: secretsOf(e),
    indexing: e.INDEXING,
    trustProxy: e.TRUST_PROXY,
    sourceSalt: sourceSaltOf(e),
    fairUse: { storeRendersPerSecond: e.STORE_RENDERS_PER_SECOND },
  };
  const plans = listenerPlans(config);
  checkBindings(plans, config);
  const seen = new Set<number>();
  for (const plan of plans) {
    if (plan.port !== 0 && seen.has(plan.port)) throw new Error(`invalid configuration: two listeners on port ${String(plan.port)}`);
    seen.add(plan.port);
  }
  return config;
}
