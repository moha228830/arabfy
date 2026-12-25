// What the whole-program load measurements share (app-load.ts, scale-out.ts): the perf database, and the program
// (tools/perf/app-server.ts) started on it as a process of its own.
import { type ChildProcess, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { z } from 'zod';
import { connectionConfig } from '../../src/kernel/db/config.ts';
import { runMigrations } from '../../src/kernel/db/migrate.ts';
import { seedPerfStore } from './seed-store.ts';

const ADMIN = process.env['ARABFY_ADMIN_USER'] ?? 'postgres';

/** Creates `database` (dropping an old one): bootstrap, migrations, the 500-product store, open sign-up. */
export async function prepareDatabase(database: string): Promise<void> {
  await dropDatabase(database);
  const maintenance = new pg.Client(connectionConfig(ADMIN, { database: 'postgres' }));
  await maintenance.connect();
  await maintenance.query(`CREATE DATABASE "${database}"`);
  await maintenance.end();
  const inDatabase = new pg.Client(connectionConfig(ADMIN, { database }));
  await inDatabase.connect();
  await inDatabase.query(await readFile(fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url)), 'utf8'));
  await inDatabase.end();
  await runMigrations({ database });
  const pool = new pg.Pool({ ...connectionConfig(ADMIN, { database }), max: 2 });
  await seedPerfStore(pool);
  await pool.query("UPDATE identity_settings SET value = 'open' WHERE key = 'signup_mode'");
  await pool.end();
}

export async function dropDatabase(database: string): Promise<void> {
  const maintenance = new pg.Client(connectionConfig(ADMIN, { database: 'postgres' }));
  await maintenance.connect();
  await maintenance.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  await maintenance.end();
}

const Announced = z.object({ appPort: z.number(), storefrontPort: z.number(), token: z.string(), storeId: z.string(), zoneId: z.string(), variants: z.array(z.string()) });

export interface Running {
  readonly child: ChildProcess;
  readonly appPort: number;
  readonly storefrontPort: number;
  readonly token: string;
  readonly storeId: string;
  readonly zoneId: string;
  readonly variants: readonly string[];
}

export interface StartOptions {
  readonly database: string;
  /** ARABFY_INSTANCE: how this process names itself in logs and shared counters. */
  readonly instance?: string;
  /** A `taskset -c` CPU list (Linux): the process is confined to those CPUs. */
  readonly cpus?: string;
}

/** Starts one program on the database and resolves with the ports it announced. */
export function startServer(options: StartOptions): Promise<Running> {
  return new Promise((resolve, reject) => {
    const script = fileURLToPath(new URL('./app-server.ts', import.meta.url));
    const [command, args] = options.cpus === undefined ? [process.execPath, [script]] : ['taskset', ['-c', options.cpus, process.execPath, script]];
    const child = spawn(command, args, {
      env: { ...process.env, ARABFY_PERF_DB: options.database, ...(options.instance === undefined ? {} : { ARABFY_INSTANCE: options.instance }) },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    // Only the text before the announcement is kept. After it the program writes one log line per request; keeping and
    // splitting those would make this process, the generator, slower by the minute and measure its own slowness.
    let pending = '';
    const read = (chunk: Buffer): void => {
      if (process.env['PERF_DEBUG'] !== undefined) process.stderr.write(chunk);
      const lines = (pending + chunk.toString('utf8')).split('\n');
      pending = lines.pop() ?? '';
      const line = lines.find((l) => l.startsWith('PERF app '));
      if (line === undefined) return;
      child.stdout.off('data', read);
      if (process.env['PERF_DEBUG'] === undefined) child.stdout.resume();
      else child.stdout.pipe(process.stderr);
      resolve({ child, ...Announced.parse(JSON.parse(line.slice('PERF app '.length))) });
    };
    child.stdout.on('data', read);
    child.once('exit', (code) => reject(new Error(`the program ended early with code ${String(code)}`)));
  });
}

export async function stopServer(server: Running): Promise<void> {
  if (server.child.exitCode !== null) return;
  const ended = new Promise((resolve) => server.child.once('exit', resolve));
  server.child.kill('SIGTERM');
  await ended;
}
