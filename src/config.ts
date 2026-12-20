// The program's settings, read from the environment once at start and checked
// with zod (spec 5, 12.3). A bad value stops the program before it opens a port.
// Secrets (provider keys, database passwords) are read here or by the database
// kernel from the environment; they never have a default.
import { z } from 'zod';
import { checkBindings, type ListenerPlan } from './kernel/http/binding.ts';
import { parseTrustProxy } from './kernel/http/trust-proxy.ts';
import type { UrlConfig } from './kernel/http/urls.ts';

const port = z.coerce.number().int().min(0).max(65_535);
const usd = z.coerce.number().positive().max(1_000_000);
const text = z.string().trim().min(1);

const Env = z.object({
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
  /** How confirmation mail leaves the program. Only 'log' exists until the mail provider lands (m7). */
  MAIL_TRANSPORT: z.enum(['log']).default('log'),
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

export interface AppConfig {
  readonly urls: UrlConfig;
  readonly coreAddress: string;
  readonly workshopAddress: string;
  readonly ports: { readonly app: number; readonly storefront: number; readonly relay: number; readonly tools: number };
  /** Present only when the keys of the relay and the image provider are all given. */
  readonly studio: StudioConfig | undefined;
  readonly sampleMedia: boolean;
  readonly mediaDir: string;
  readonly mail: { readonly transport: 'log' };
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

/** Every listener the program will open. The relay and the tool door exist only with the studio. */
export function listenerPlans(config: AppConfig): ListenerPlan[] {
  const plans: ListenerPlan[] = [
    { name: 'app', role: 'core', host: config.coreAddress, port: config.ports.app },
    { name: 'storefront', role: 'core', host: config.coreAddress, port: config.ports.storefront },
  ];
  if (config.studio !== undefined) {
    plans.push(
      { name: 'relay', role: 'workshop', host: config.workshopAddress, port: config.ports.relay },
      { name: 'tools', role: 'workshop', host: config.workshopAddress, port: config.ports.tools },
    );
  }
  return plans;
}

export function loadConfig(env: Readonly<Record<string, string | undefined>>): AppConfig {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    throw new Error(`invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const e = parsed.data;
  const config: AppConfig = {
    urls: { scheme: e.PUBLIC_SCHEME, platformDomain: e.PLATFORM_DOMAIN, storesDomain: e.STORES_DOMAIN, ...(e.PUBLIC_PORT === undefined ? {} : { port: e.PUBLIC_PORT }) },
    coreAddress: e.CORE_ADDRESS,
    workshopAddress: e.WORKSHOP_ADDRESS,
    ports: { app: e.APP_PORT, storefront: e.STOREFRONT_PORT, relay: e.RELAY_PORT, tools: e.TOOLS_PORT },
    studio: studioOf(e),
    sampleMedia: e.SAMPLE_MEDIA === '1',
    mediaDir: e.MEDIA_DIR,
    mail: { transport: e.MAIL_TRANSPORT },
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
