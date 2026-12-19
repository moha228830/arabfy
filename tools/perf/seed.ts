// Builds the database of the m1 measurement: creates it (dropping an old one),
// applies the bootstrap and migrations, and seeds the 500-product store.
//
//   PGHOST=perfdb node tools/perf/seed.ts            (database arabfy_perf)
//
// Connects as the superuser named by ARABFY_ADMIN_USER (postgres by default).
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { connectionConfig } from '../../src/kernel/db/config.ts';
import { runMigrations } from '../../src/kernel/db/migrate.ts';
import { seedPerfStore } from './seed-store.ts';

const DATABASE = process.env['ARABFY_PERF_DB'] ?? 'arabfy_perf';
if (!/^arabfy_[a-z0-9_]+$/.test(DATABASE)) throw new Error(`refusing odd database name ${DATABASE}`);
const admin = process.env['ARABFY_ADMIN_USER'] ?? 'postgres';

const maintenance = new pg.Client(connectionConfig(admin, { database: 'postgres' }));
await maintenance.connect();
await maintenance.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
await maintenance.query(`CREATE DATABASE "${DATABASE}"`);
await maintenance.end();

const inDatabase = new pg.Client(connectionConfig(admin, { database: DATABASE }));
await inDatabase.connect();
// The roles are cluster-wide: a second database on one cluster finds them already made.
const bootstrap = await readFile(fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url)), 'utf8');
await inDatabase.query(bootstrap);
await inDatabase.end();
await runMigrations({ database: DATABASE });

const pool = new pg.Pool({ ...connectionConfig(admin, { database: DATABASE }), max: 2 });
const seeded = await seedPerfStore(pool);
await pool.end();
console.log(`PERF seeded ${JSON.stringify({ database: DATABASE, ...seeded })}`);
