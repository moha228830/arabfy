// Superuser access to the test cluster, used only to create, clone and drop
// databases and to seed rows. Never used by the code under test.
import pg from 'pg';
import { connectionConfig } from '../../src/kernel/db/config.ts';

const adminUser = process.env['ARABFY_ADMIN_USER'] ?? 'postgres';

export async function adminClient(database: string): Promise<pg.Client> {
  const client = new pg.Client(connectionConfig(adminUser, { database }));
  await client.connect();
  return client;
}

export function adminPool(database: string): pg.Pool {
  const pool = new pg.Pool({ ...connectionConfig(adminUser, { database }), max: 2 });
  pool.on('error', () => undefined);
  return pool;
}

function assertName(name: string): void {
  if (!/^arabfy_[a-z0-9_]+$/.test(name)) throw new Error(`refusing odd database name ${name}`);
}

export async function cloneDatabase(template: string, name: string): Promise<void> {
  assertName(template);
  assertName(name);
  const client = await adminClient('postgres');
  try {
    // A clone fails while anything is still connected to the template; wait briefly.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await client.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
        return;
      } catch (error) {
        const busy = error instanceof Error && 'code' in error && error.code === '55006';
        if (!busy || attempt >= 50) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  } finally {
    await client.end();
  }
}

export async function dropDatabase(name: string): Promise<void> {
  assertName(name);
  const client = await adminClient('postgres');
  try {
    await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  } finally {
    await client.end();
  }
}
