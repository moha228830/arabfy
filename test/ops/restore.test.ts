// The restore drill (spec 18, m8: "a successful restore drill"). In containers, with the scripts of ops/postgres
// exactly as production runs them:
//   1. a Postgres with WAL archiving (ops/postgres/entrypoint.sh), the application's bootstrap and migrations, seeded rows;
//   2. a base backup (ops/postgres/base-backup.sh), verified by pg_verifybackup;
//   3. more rows, then the instant we want back, then rows we must NOT get back, then the segment is archived;
//   4. a fresh Postgres restored to that instant (ops/postgres/restore.sh) from the backup volume alone;
//   5. the rows before the instant are there, the rows after it are not, the row security still separates the
//      stores, and the migrations table is the same as it was.
// Everything it makes (containers, one volume, one network) carries a label and is removed in `afterAll`, and a run that
// was killed leaves resources that the next run's start removes.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/kernel/db/index.ts';
import { runMigrations } from '../../src/kernel/db/migrate.ts';
import { createDockerApi } from '../../src/modules/studio/infra/workshop/docker-api.ts';
import { tarFile } from '../../src/modules/studio/infra/workshop/tar.ts';

const IMAGE = process.env['DRILL_POSTGRES_IMAGE'] ?? 'postgres:17-alpine';
const LABEL = 'arabfy.drill';
const OPS = ['archive-wal.sh', 'fetch-wal.sh', 'entrypoint.sh', 'base-backup.sh', 'restore.sh', 'backup-status.sh'];
const OPS_DIR = fileURLToPath(new URL('../../ops/postgres/', import.meta.url));
const BOOTSTRAP = fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url));
const docker = createDockerApi({ socketPath: '/var/run/docker.sock' });

const run = randomBytes(4).toString('hex');
const names = { network: `arabfy-drill-${run}`, volume: `arabfy-drill-${run}-backup`, primary: `arabfy-drill-${run}-primary`, restored: `arabfy-drill-${run}-restored` };
const made = { containers: [] as string[], volume: false, network: false, joined: false };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The scripts as one tar, at /ops/postgres, executable. tarFile ends each file with the end marker: only the last may. */
function opsTar(): Uint8Array {
  const parts = OPS.map((file) => tarFile(`ops/postgres/${file}`, readFileSync(`${OPS_DIR}${file}`), { uid: 0, gid: 0, mode: 0o755 }));
  const body = parts.map((p, i) => (i === parts.length - 1 ? p : p.subarray(0, p.byteLength - 1024)));
  return Buffer.concat(body);
}

async function createContainer(name: string, body: Record<string, unknown>): Promise<string> {
  const id = await docker.create({ name, body: { Image: IMAGE, Labels: { [LABEL]: run }, ...body } });
  made.containers.push(id);
  await docker.putArchive(id, '/', opsTar());
  await docker.start(id);
  return id;
}

/** Runs a command in a container; its exit code and everything it printed (the Docker stream is framed: 8 bytes, then the text). */
async function exec(id: string, cmd: readonly string[], options: { user?: string; env?: readonly string[] } = {}): Promise<{ code: number; out: string }> {
  const execId = await docker.createExec(id, { AttachStdout: true, AttachStderr: true, Cmd: [...cmd], ...(options.user === undefined ? {} : { User: options.user }), Env: options.env ?? [] });
  const response = await docker.startExec(execId);
  const chunks: Buffer[] = [];
  for await (const chunk of response.body) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks);
  let out = '';
  for (let at = 0; at + 8 <= raw.length; ) {
    const size = raw.readUInt32BE(at + 4);
    out += raw.subarray(at + 8, at + 8 + size).toString('utf8');
    at += 8 + size;
  }
  for (let i = 0; i < 50; i += 1) {
    const info = await docker.inspectExec(execId);
    if (!info.running && info.exitCode !== undefined) return { code: info.exitCode, out };
    await sleep(100);
  }
  throw new Error(`exec did not end: ${cmd.join(' ')}`);
}

async function waitFor<T>(what: string, probe: () => Promise<T | undefined>, ms = 90_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch {
      // not there yet
    }
    if (Date.now() > until) throw new Error(`gave up waiting for ${what}`);
    await sleep(250);
  }
}

async function connect(host: string, database: string): Promise<pg.Client> {
  return waitFor(`Postgres at ${host}`, async () => {
    const client = new pg.Client({ host, user: 'postgres', database });
    client.on('error', () => undefined);
    try {
      await client.connect();
      await client.query('SELECT 1');
      return client;
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
  });
}

async function removeEverything(): Promise<void> {
  for (const id of made.containers.toReversed()) await docker.remove(id).catch(() => undefined);
  if (made.joined) await docker.disconnectNetwork(names.network, hostname()).catch(() => undefined);
  if (made.network) await docker.removeNetwork(names.network).catch(() => undefined);
  if (made.volume) await docker.removeVolume(names.volume).catch(() => undefined);
}

/** What a run that was killed left behind: older than ten minutes, with the label. */
async function removeStale(): Promise<void> {
  for (const old of await docker.list([LABEL])) {
    if (Date.now() - old.created > 10 * 60_000) await docker.remove(old.id).catch(() => undefined);
  }
  for (const volume of await docker.listVolumes([LABEL])) await docker.removeVolume(volume).catch(() => undefined);
  for (const network of await docker.listNetworks([LABEL])) {
    if (Object.keys(network.Containers ?? {}).length === 0) await docker.removeNetwork(network.Name).catch(() => undefined);
  }
}

const DB = 'arabfy_drill';
let primaryId = '';
let source: pg.Client;
let restoredApp: Database | undefined;
let restoredHost = '';
const stores = { a: randomUUID(), b: randomUUID(), c: randomUUID(), late: randomUUID() };
let target = '';
let archivedSegment = '';
let migrationsBefore: readonly unknown[] = [];

const policiesIn = async (c: pg.Client): Promise<number> => Number((await c.query<{ n: string }>('SELECT count(*) AS n FROM pg_policies')).rows[0]?.n);
const policy = (store: string, kind: string): Promise<unknown> =>
  source.query("INSERT INTO store_policies (store_id, kind, body_ar, body_en, updated_at) VALUES ($1, $2, 'x', 'x', now())", [store, kind]);
const addStore = (id: string, subdomain: string): Promise<unknown> => source.query('INSERT INTO stores (id, subdomain) VALUES ($1, $2)', [id, subdomain]);

beforeAll(async () => {
  await removeStale();
  if (!(await docker.imageExists(IMAGE))) throw new Error(`the drill needs the image ${IMAGE} (it is the one the db service uses)`);
  await docker.createNetwork(names.network, { [LABEL]: run });
  made.network = true;
  await docker.connectNetwork(names.network, hostname());
  made.joined = true;
  await docker.createVolume(names.volume, { [LABEL]: run }, {});
  made.volume = true;
  primaryId = await createContainer(names.primary, {
    Entrypoint: ['sh', '/ops/postgres/entrypoint.sh'],
    Env: ['POSTGRES_HOST_AUTH_METHOD=trust', `POSTGRES_DB=${DB}`],
    HostConfig: { Binds: [`${names.volume}:/backup`], Tmpfs: { '/var/lib/postgresql/data': 'rw,mode=0700,size=1g' }, NetworkMode: names.network },
  });
  source = await connect(names.primary, DB);
}, 120_000);

afterAll(async () => {
  await source?.end().catch(() => undefined);
  await restoredApp?.close().catch(() => undefined);
  await removeEverything();
}, 60_000);

describe('the restore drill', () => {
  it('has WAL archiving on in the database the program runs on', async () => {
    const settings = await source.query<{ name: string; setting: string }>("SELECT name, setting FROM pg_settings WHERE name IN ('archive_mode', 'wal_level')");
    expect(Object.fromEntries(settings.rows.map((r) => [r.name, r.setting]))).toEqual({ archive_mode: 'on', wal_level: 'replica' });
  });

  it('takes a verified base backup of the migrated, seeded database', async () => {
    await source.query(readFileSync(BOOTSTRAP, 'utf8'));
    await runMigrations({ host: names.primary, database: DB });
    migrationsBefore = (await source.query('SELECT name, checksum FROM schema_migrations ORDER BY name')).rows;
    expect(migrationsBefore.length).toBeGreaterThan(20);
    await addStore(stores.a, 'drill-a');
    await addStore(stores.b, 'drill-b');
    await policy(stores.a, 'return');
    await policy(stores.a, 'privacy');
    await policy(stores.b, 'return');

    const backup = await exec(primaryId, ['sh', '/ops/postgres/base-backup.sh'], { user: 'postgres' });
    expect(backup.out).toContain('base backup: /backup/base/');
    expect(backup.code).toBe(0);
    const listing = await exec(primaryId, ['ls', '/backup/base']);
    expect(listing.out.trim().split(/\s+/u)).toHaveLength(1);
    expect(listing.out).not.toContain('partial');
    const status = await exec(primaryId, ['sh', '/ops/postgres/backup-status.sh'], { user: 'postgres' });
    expect(status).toMatchObject({ code: 0 });
  }, 90_000);

  it('writes more rows, names the instant to come back to, and archives the WAL after it', async () => {
    await sleep(1100);
    await addStore(stores.c, 'drill-c');
    await policy(stores.c, 'return');
    await policy(stores.a, 'contact');
    await sleep(1100);
    target = (await source.query<{ t: string }>("SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS t")).rows[0]?.t ?? '';
    await sleep(1500);
    await addStore(stores.late, 'drill-late');
    await policy(stores.b, 'privacy');
    await policy(stores.c, 'privacy');
    const segment = (await source.query<{ f: string }>('SELECT pg_walfile_name(pg_current_wal_lsn()) AS f')).rows[0]?.f ?? '';
    await source.query('SELECT pg_switch_wal()');
    await waitFor('the segment to be archived', async () => {
      const r = await source.query<{ last: string | null; failed: string | null }>('SELECT last_archived_wal AS last, last_failed_wal AS failed FROM pg_stat_archiver');
      const last = r.rows[0]?.last;
      return last !== null && last !== undefined && last >= segment ? true : undefined;
    });
    archivedSegment = segment;
    const archived = await exec(primaryId, ['ls', '/backup/wal']);
    expect(archived.out).toContain(`${segment}.gz`);
    expect(archived.out).not.toContain('.tmp');
    // Every segment is stored compressed: a segment closed early is zero-padded to 16 MB, and archived raw once a
    // minute it filled the trial server's disk in a week. Compressed it is a few kilobytes.
    const raw = archived.out.trim().split(/\s+/u).filter((name) => /^[0-9A-F]{24}$/u.test(name));
    expect(raw).toEqual([]);
    const size = await exec(primaryId, ['stat', '-c', '%s', `/backup/wal/${segment}.gz`]);
    expect(Number(size.out.trim())).toBeLessThan(1_000_000);
  }, 60_000);

  it('restores a fresh Postgres to that instant from the backup volume alone', async () => {
    await createContainer(names.restored, {
      Entrypoint: ['sh', '/ops/postgres/restore.sh'],
      Env: [`TARGET_TIME=${target}`, 'DATA_DIR=/restore', 'BACKUP_DIR=/backup'],
      HostConfig: { Binds: [`${names.volume}:/backup:ro`], Tmpfs: { '/restore': 'rw,mode=0700,size=1g' }, NetworkMode: names.network },
    });
    restoredHost = names.restored;
    const client = await connect(restoredHost, DB);
    try {
      await waitFor('the recovery to end', async () => ((await client.query<{ r: boolean }>('SELECT pg_is_in_recovery() AS r')).rows[0]?.r === false ? true : undefined));
      const count = async (table: string): Promise<number> => Number((await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n);
      // Before the instant: the two stores of the backup and the one after it, with their policies. After it: nothing.
      expect(await count('stores')).toBe(3);
      expect(await count('store_policies')).toBe(5);
      expect((await client.query('SELECT 1 FROM stores WHERE id = $1', [stores.late])).rowCount).toBe(0);
      expect((await client.query('SELECT 1 FROM stores WHERE id = $1', [stores.c])).rowCount).toBe(1);
      // The migrations table is intact: the same names and checksums, so the program starts on it and migrates nothing.
      expect((await client.query('SELECT name, checksum FROM schema_migrations ORDER BY name')).rows).toEqual(migrationsBefore);
      expect(await runMigrations({ host: restoredHost, database: DB })).toEqual([]);
      // Row security is still on, forced, and still has its policies.
      const flags = await client.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'store_policies'");
      expect(flags.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      expect(await policiesIn(client)).toBe(await policiesIn(source));
    } finally {
      await client.end();
    }
  }, 150_000);

  it('keeps the stores apart on the restored database, as the program role sees it', async () => {
    restoredApp = createDatabase({ host: restoredHost, database: DB });
    const seen = (store: string): Promise<string[]> =>
      restoredApp?.withStore(store, async (tx) => (await sql<{ kind: string }>`SELECT kind FROM store_policies`.execute(tx)).rows.map((r) => r.kind)) ?? Promise.resolve([]);
    expect((await seen(stores.a)).toSorted()).toEqual(['contact', 'privacy', 'return']);
    expect(await seen(stores.b)).toEqual(['return']);
    expect(await seen(stores.c)).toEqual(['return']);
    // A store that exists only after the instant has nothing here, and the role cannot read across stores.
    expect(await seen(stores.late)).toEqual([]);
  });

  it('keeps only the newest backups, and the WAL they need', async () => {
    const second = await exec(primaryId, ['sh', '/ops/postgres/base-backup.sh'], { user: 'postgres', env: ['BACKUP_KEEP=1'] });
    expect(second.code).toBe(0);
    const bases = (await exec(primaryId, ['ls', '/backup/base'])).out.trim().split(/\s+/u);
    expect(bases).toHaveLength(1);
    // The WAL before the surviving backup is gone, compressed or not: the archive does not grow without end.
    const label = (await exec(primaryId, ['cat', `/backup/base/${bases[0]}/backup_label`])).out;
    const first = /START WAL LOCATION: .*\(file ([0-9A-F]{24})\)/u.exec(label)?.[1] ?? '';
    expect(first).toMatch(/^[0-9A-F]{24}$/u);
    // (The few-byte `.backup` history files are kept: pg_archivecleanup removes segments only.)
    const left = (await exec(primaryId, ['ls', '/backup/wal'])).out.trim().split(/\s+/u).filter((name) => /^[0-9A-F]{24}/u.test(name));
    expect(left.filter((name) => name.slice(0, 24) < first && !name.includes('.backup'))).toEqual([]);
    expect(left.join(' ')).not.toContain(archivedSegment);
    // The restore of the instant before the surviving backup is refused with a reason, not guessed.
    const refused = await exec(primaryId, ['sh', '/ops/postgres/restore.sh'], { env: [`TARGET_TIME=${target}`, 'DATA_DIR=/tmp/never'] });
    expect(refused.code).toBe(3);
  }, 90_000);
});
