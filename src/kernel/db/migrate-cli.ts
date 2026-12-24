// `pnpm db:migrate [-- --bootstrap]`. Connects as arabfy_migrator using the PG*
// environment. With --bootstrap it first runs db/bootstrap.sql as the
// superuser (ARABFY_ADMIN_USER, default postgres), which creates the roles.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { directConnectionConfig } from './config.ts';
import { runMigrations } from './migrate.ts';

function out(message: string): void {
  process.stdout.write(`${message}\n`);
}

const bootstrapPath = fileURLToPath(new URL('../../../db/bootstrap.sql', import.meta.url));

async function bootstrap(): Promise<void> {
  const admin = new pg.Client({
    ...directConnectionConfig(process.env['ARABFY_ADMIN_USER'] ?? 'postgres'),
    ...(process.env['ARABFY_ADMIN_PASSWORD'] === undefined ? {} : { password: process.env['ARABFY_ADMIN_PASSWORD'] }),
  });
  await admin.connect();
  try {
    await admin.query(await readFile(bootstrapPath, 'utf8'));
  } finally {
    await admin.end();
  }
}

if (process.argv.includes('--bootstrap')) {
  await bootstrap();
  out('bootstrap: ok');
}
const applied = await runMigrations({}, { log: (message) => out(message) });
out(applied.length === 0 ? 'migrations: up to date' : `migrations: ${applied.length} applied`);
