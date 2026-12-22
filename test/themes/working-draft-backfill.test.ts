// Migration 0039 on a database that already has stores (spec 11.4.1). The suite's template database is built from
// empty, so the backfill at the end of 0039 never met a row there. This builds the data as 0038 left it (a published
// version, newer versions that passed, versions that build jobs made), applies 0039 on top, and checks the working
// draft and the sources it sets.
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultMigrationsDir, runMigrations } from '../../src/kernel/db/migrate.ts';
import { adminClient, adminPool, dropDatabase } from '../support/admin.ts';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { GATE_PASSED } from './db-seed.ts';

const bootstrapPath = fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url));
const name = `arabfy_mig_${randomBytes(6).toString('hex')}`;
let scratch = '';
let admin: pg.Pool;

/** The migrations up to and including `last`, copied to their own folder, so a run applies exactly those. */
async function migrationsUpTo(last: string): Promise<string> {
  const dir = join(scratch, last);
  await mkdir(dir, { recursive: true });
  for (const file of (await readdir(defaultMigrationsDir)).filter((f) => /^\d{4}_.+\.sql$/.test(f) && f.slice(0, 4) <= last)) {
    await cp(join(defaultMigrationsDir, file), join(dir, file));
  }
  return dir;
}

const at = (minute: number): string => new Date(Date.UTC(2030, 0, 1, 0, minute)).toISOString();

async function store(label: string): Promise<string> {
  const id = randomUUID();
  await admin.query('INSERT INTO stores (id, subdomain) VALUES ($1, $2)', [id, `${label}-${randomBytes(3).toString('hex')}`]);
  return id;
}

/** A version as 0038 stored it: born a draft, then walked to `final` along the allowed moves, born at `minute`. */
async function version(storeId: string, minute: number, final: 'passed' | 'failed' | 'published' | 'superseded'): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO theme_versions (store_id, id, status, contract_version, created_at) VALUES ($1, $2, 'draft', 1, $3)`, [storeId, id, at(minute)]);
  const failedResult = { passed: false, contractVersion: 1, checks: [{ id: 'b3', outcome: 'fail', problems: [{ code: 'b3.x', message: { ar: 'x', en: 'x' } }], ms: 1 }], ms: 1 };
  const steps: Record<typeof final, readonly (readonly [string, unknown])[]> = {
    failed: [['failed', failedResult]],
    passed: [['passed', GATE_PASSED]],
    published: [['passed', GATE_PASSED], ['published', null]],
    superseded: [['passed', GATE_PASSED], ['published', null], ['superseded', null]],
  };
  for (const [status, gate] of steps[final]) {
    await admin.query(`UPDATE theme_versions SET status = $3, gate_result = COALESCE($4::jsonb, gate_result) WHERE store_id = $1 AND id = $2`, [storeId, id, status, gate === null ? null : JSON.stringify(gate)]);
  }
  return id;
}

/** A succeeded build job that offered `versionId`. Written with triggers off: the job's own history is not what this test is about. */
async function jobThatMade(storeId: string, versionId: string, minute: number): Promise<void> {
  const client = await adminClient(name);
  try {
    await client.query('SET session_replication_role = replica');
    await client.query(
      `INSERT INTO build_jobs (store_id, id, account_id, kind, state, request, last_reason, theme_changed, result_theme_version_id, created_at, state_since)
       VALUES ($1, $2, $3, 'build', 'succeeded', 'متجر', 'gate_passed', true, $4, $5, $5)`,
      [storeId, randomUUID(), randomUUID(), versionId, at(minute)],
    );
  } finally {
    await client.end();
  }
}

async function setState(storeId: string): Promise<void> {
  await admin.query('INSERT INTO theme_state (store_id) VALUES ($1) ON CONFLICT DO NOTHING', [storeId]);
}

interface Seeded {
  readonly published: string;
  readonly waitingAi: string;
  readonly waitingEdit: string;
  readonly old: string;
}
const seeded: Record<string, Seeded | Record<string, string>> = {};
const stores: Record<string, string> = {};

/** A key the test itself set: missing means the setup broke, so it throws instead of asserting a type. */
function need<T>(record: Readonly<Record<string, T>>, key: string): T {
  const value = record[key];
  if (value === undefined) throw new Error(`the setup did not make ${key}`);
  return value;
}
const ids = (key: string): Record<string, string> => {
  const value = need(seeded, key);
  const out: Record<string, string> = {};
  for (const [label, id] of Object.entries(value)) {
    if (typeof id !== 'string') throw new Error(`seeded ${key}.${label} is not an id`);
    out[label] = id;
  }
  return out;
};

beforeAll(async () => {
  scratch = join(tmpdir(), `arabfy-mig-${randomBytes(4).toString('hex')}`);
  const maintenance = await adminClient('postgres');
  try {
    await maintenance.query(`CREATE DATABASE "${name}"`);
  } finally {
    await maintenance.end();
  }
  const inside = await adminClient(name);
  try {
    await inside.query(await readFile(bootstrapPath, 'utf8'));
  } finally {
    await inside.end();
  }
  admin = adminPool(name);
  await runMigrations({ database: name }, { dir: await migrationsUpTo('0038') });

  // A: a published version made by a job, and after it a job's passed version, then a merchant's save that passed.
  stores['A'] = await store('a');
  const a1 = await version(stores['A'], 1, 'superseded');
  const a2 = await version(stores['A'], 2, 'published');
  const a3 = await version(stores['A'], 3, 'passed');
  const a4 = await version(stores['A'], 4, 'failed');
  const a5 = await version(stores['A'], 5, 'passed');
  await jobThatMade(stores['A'], a1, 1);
  await jobThatMade(stores['A'], a2, 2);
  await jobThatMade(stores['A'], a3, 3);
  await setState(stores['A']);
  seeded['A'] = { a1, a2, a3, a4, a5 };

  // B: published, nothing newer waiting.
  stores['B'] = await store('b');
  seeded['B'] = { published: await version(stores['B'], 1, 'published') };
  await setState(stores['B']);

  // C: a passed version older than the published one is not waiting for anything.
  stores['C'] = await store('c');
  const c1 = await version(stores['C'], 1, 'passed');
  const c2 = await version(stores['C'], 2, 'published');
  seeded['C'] = { c1, c2 };
  await setState(stores['C']);

  // D: never published: its newest passed version is what waits (a first build that was not published), no theme_state row yet.
  stores['D'] = await store('d');
  const d1 = await version(stores['D'], 1, 'passed');
  const d2 = await version(stores['D'], 2, 'failed');
  const d3 = await version(stores['D'], 3, 'passed');
  await jobThatMade(stores['D'], d3, 3);
  seeded['D'] = { d1, d2, d3 };

  // E: a store with no version at all.
  stores['E'] = await store('e');
  await setState(stores['E']);

  // F: only a failed version.
  stores['F'] = await store('f');
  seeded['F'] = { f1: await version(stores['F'], 1, 'failed') };

  await runMigrations({ database: name }, { dir: await migrationsUpTo('0039') });
});

afterAll(async () => {
  await admin?.end();
  await dropDatabase(name);
  await rm(scratch, { recursive: true, force: true });
});

const working = async (storeId: string): Promise<string | null | undefined> =>
  (await admin.query<{ working_version_id: string | null }>('SELECT working_version_id FROM theme_state WHERE store_id = $1', [storeId])).rows[0]?.working_version_id;

const provenance = async (storeId: string): Promise<Record<string, string>> => {
  const r = await admin.query<{ id: string; source: string; actor_kind: string }>('SELECT id, source, actor_kind FROM theme_versions WHERE store_id = $1', [storeId]);
  return Object.fromEntries(r.rows.map((row) => [row.id, `${row.source}/${row.actor_kind}`]));
};

describe('0039 on stores that existed under 0038', () => {
  it('runs on a database with data in it (the guard that fixes `source` must not refuse the backfill)', () => {
    expect(Object.keys(stores)).toHaveLength(6);
  });

  it('makes the newest passed version after the published one the working draft, and ignores a failed one', async () => {
    const s = ids('A');
    expect(await working(need(stores, 'A'))).toBe(s['a5']);
  });

  it('marks the versions a build job made as ai, and every other version as the editor\'s default', async () => {
    const s = ids('A');
    expect(await provenance(need(stores, 'A'))).toEqual({
      [need(s, 'a1')]: 'ai/ai_job',
      [need(s, 'a2')]: 'ai/ai_job',
      [need(s, 'a3')]: 'ai/ai_job',
      [need(s, 'a4')]: 'editor/system',
      [need(s, 'a5')]: 'editor/system',
    });
  });

  it('leaves a store whose published version is the newest without a working draft', async () => {
    expect(await working(need(stores, 'B'))).toBeNull();
  });

  it('does not make a passed version older than the published one the working draft', async () => {
    expect(await working(need(stores, 'C'))).toBeNull();
  });

  it('makes the newest passed version of a never published store the working draft, creating its state row', async () => {
    const s = ids('D');
    expect(await working(need(stores, 'D'))).toBe(s['d3']);
    expect((await provenance(need(stores, 'D')))[need(s, 'd3')]).toBe('ai/ai_job');
    expect((await provenance(need(stores, 'D')))[need(s, 'd1')]).toBe('editor/system');
  });

  it('leaves a store with no version, or only a failed one, with no working draft', async () => {
    expect(await working(need(stores, 'E'))).toBeNull();
    expect(await working(need(stores, 'F'))).toBeUndefined();
  });
});
