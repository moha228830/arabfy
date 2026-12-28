// The server of the m1 measurement, a process of its own so the load generator
// does not share its CPU (spec 16). The same wiring a deployment would use for
// the storefront: Postgres ports, the real render pool on the render role, the
// storefront use case and its Fastify plugin.
//
//   PGHOST=perfdb node tools/perf/server.ts [--port 3000] [--workers N] [--traffic]
//
// `--traffic` adds the visit counting (spec 18.11): the tag on every page, the script and the beacon.
//
// Prints `PERF listening <port>` when it can answer, and `PERF stats {...}` of
// the render pool every ten seconds. SIGTERM stops it cleanly.
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';
import Fastify from 'fastify';
import { composeTraffic } from '../../src/compose/traffic.ts';
import { createFixedClock, systemClock } from '../../src/kernel/clock.ts';
import { createDatabase } from '../../src/kernel/db/index.ts';
import { createPreviewTokens } from '../../src/modules/themes/application/preview-token.ts';
import { createStorefront } from '../../src/modules/themes/application/storefront/index.ts';
import { createHotPath } from '../../src/modules/themes/application/storefront/hot-path.ts';
import { storefrontRoutes } from '../../src/modules/themes/http/storefront-routes.ts';
import { createPostgresPreviewTokenStore } from '../../src/modules/themes/infra/postgres-preview-tokens.ts';
import { createRenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { createPostgresStorefrontPorts } from '../../src/modules/themes/infra/storefront/index.ts';

const { values } = parseArgs({ options: { port: { type: 'string', default: '3000' }, workers: { type: 'string' }, traffic: { type: 'boolean', default: false } } });
const database = process.env['ARABFY_PERF_DB'] ?? 'arabfy_perf';
// The render workers connect from the environment.
process.env['PGDATABASE'] = database;

const urls = { scheme: 'http', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' } as const;
const db = createDatabase({ database });
const pool = createRenderPool({ size: values.workers === undefined ? availableParallelism() : Number(values.workers) });
await pool.ready();

const clock = createFixedClock(new Date());
const previews = createPreviewTokens({ store: createPostgresPreviewTokenStore(db), clock });
const ports = createPostgresStorefrontPorts(db);
const log = { error: (event: string, fields: Readonly<Record<string, unknown>>): void => console.error(`PERF log ${event} ${JSON.stringify(fields)}`) };
const traffic = values.traffic ? composeTraffic({ db, clock: systemClock }).storefront : undefined;
const storefront = createStorefront({ urls, ...ports, previews, renderer: { render: (request) => pool.render(request), close: () => pool.close() }, log, ...(traffic?.beacon === undefined ? {} : { beacon: traffic.beacon }) });

const app = Fastify({ logger: false });
traffic?.install?.(app, { stores: createHotPath({ stores: ports.stores, revisions: ports.revisions }).stores, urls });
await app.register(storefrontRoutes({ storefront, urls }));
await app.listen({ host: '0.0.0.0', port: Number(values.port) });
const address = app.server.address();
console.log(`PERF listening ${typeof address === 'object' && address !== null ? address.port : values.port}`);

const ticker = setInterval(() => {
  const cpu = process.cpuUsage();
  console.log(`PERF stats ${JSON.stringify({ ...pool.stats(), cpuMs: Math.round((cpu.user + cpu.system) / 1000) })}`);
}, 10_000);
async function stop(): Promise<void> {
  clearInterval(ticker);
  await app.close();
  await pool.close();
  await db.close();
}
process.once('SIGTERM', () => void stop().then(() => process.exit(0)));
process.once('SIGINT', () => void stop().then(() => process.exit(0)));
