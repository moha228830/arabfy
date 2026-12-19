// THM-3: a version that did not pass the gate cannot be published, and the
// database itself says no. Everything here talks to Postgres as a raw
// arabfy_app connection (or the superuser, for what the app role cannot even
// try), with no application code in between. Also the transition table of
// spec 11.4, the immutability of versions and files, and one published per store.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../../src/kernel/ids.ts';
import {
  asStore,
  GATE_FAILED,
  GATE_PASSED,
  insertFile,
  seedStore,
  seedVersion,
  sha256Hex,
  statusOf,
  type SeededStore,
  type VersionFinal,
} from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let a: SeededStore;
let b: SeededStore;

beforeAll(async () => {
  td = await createTestDatabase();
  a = await seedStore(td, 'alpha-shop');
  b = await seedStore(td, 'beta-shop');
});

afterAll(async () => {
  await td.drop();
});

/** One statement as arabfy_app for `store`, in its own transaction; resolves to the pg error code or 'ok'. */
async function outcome(store: string, text: string, params: unknown[] = []): Promise<string> {
  try {
    await asStore(td.rawPool('arabfy_app'), store, (c) => c.query(text, params));
    return 'ok';
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') return `${error.code}: ${error.message}`;
    throw error;
  }
}

const setStatus = (store: string, id: string, status: string, gate?: unknown): Promise<string> =>
  outcome(
    store,
    gate === undefined
      ? 'UPDATE theme_versions SET status = $3 WHERE store_id = $1 AND id = $2'
      : 'UPDATE theme_versions SET status = $3, gate_result = $4 WHERE store_id = $1 AND id = $2',
    gate === undefined ? [store, id, status] : [store, id, status, JSON.stringify(gate)],
  );

describe('THM-3: only a version that passed the gate can be published', () => {
  it('a version is born a draft: inserting it as passed, published, failed or superseded is refused', async () => {
    for (const status of ['passed', 'published', 'failed', 'superseded']) {
      const result = await outcome(
        a.id,
        `INSERT INTO theme_versions (store_id, id, status, contract_version, gate_result) VALUES ($1, $2, $3, 1, $4)`,
        [a.id, newId(), status, JSON.stringify(GATE_PASSED)],
      );
      expect(result, status).toMatch(/^23514/);
    }
    expect(await outcome(a.id, `INSERT INTO theme_versions (store_id, id, status, contract_version) VALUES ($1, $2, 'draft', 1)`, [a.id, newId()])).toBe('ok');
  });

  it('a draft cannot be published, superseded or put back', async () => {
    const draft = await seedVersion(td, a.id);
    expect(await setStatus(a.id, draft, 'published', GATE_PASSED)).toMatch(/^23514/);
    expect(await setStatus(a.id, draft, 'superseded', GATE_PASSED)).toMatch(/^23514/);
    expect(await statusOf(td, a.id, draft)).toBe('draft');
  });

  it('a failed version cannot be published, passed or reopened, whatever result is written with it', async () => {
    const failed = await seedVersion(td, a.id, { final: 'failed' });
    expect(await setStatus(a.id, failed, 'published')).toMatch(/^23514/);
    expect(await setStatus(a.id, failed, 'published', GATE_PASSED)).toMatch(/^23514/);
    expect(await setStatus(a.id, failed, 'passed', GATE_PASSED)).toMatch(/^23514/);
    expect(await setStatus(a.id, failed, 'draft')).toMatch(/^23514/);
    expect(await statusOf(td, a.id, failed)).toBe('failed');
  });

  it('passed needs a gate result that passed: none, an empty claim, a failing check or a missing check all fail', async () => {
    const draft = await seedVersion(td, a.id);
    expect(await setStatus(a.id, draft, 'passed')).toMatch(/^23514/);
    expect(await setStatus(a.id, draft, 'passed', { passed: true })).toMatch(/^23514/);
    expect(await setStatus(a.id, draft, 'passed', { passed: true, checks: [] })).toMatch(/^23514/);
    expect(await setStatus(a.id, draft, 'passed', GATE_FAILED)).toMatch(/^23514/);
    const missing = { ...GATE_PASSED, checks: GATE_PASSED.checks.slice(1) };
    expect(await setStatus(a.id, draft, 'passed', missing)).toMatch(/^23514/);
    const lying = { ...GATE_FAILED, passed: true };
    expect(await setStatus(a.id, draft, 'passed', lying)).toMatch(/^23514/);
    expect(await setStatus(a.id, draft, 'passed', 'true')).toMatch(/^23514/);
    expect(await statusOf(td, a.id, draft)).toBe('draft');
    expect(await setStatus(a.id, draft, 'passed', GATE_PASSED)).toBe('ok');
  });

  it('failed needs a gate result that did not pass', async () => {
    const draft = await seedVersion(td, a.id);
    expect(await setStatus(a.id, draft, 'failed')).toMatch(/^23514/);
    expect(await setStatus(a.id, draft, 'failed', GATE_PASSED)).toMatch(/^23514/);
    expect(await setStatus(a.id, draft, 'failed', GATE_FAILED)).toBe('ok');
  });

  it('a skipped check is allowed, as in the gate itself', async () => {
    const draft = await seedVersion(td, a.id);
    const skipped = { ...GATE_PASSED, checks: GATE_PASSED.checks.map((c) => (c.id === 'b8' ? { ...c, outcome: 'skipped' } : c)) };
    expect(await setStatus(a.id, draft, 'passed', skipped)).toBe('ok');
  });

  it('a draft has no gate result: one cannot be planted on it', async () => {
    const draft = await seedVersion(td, a.id);
    expect(await outcome(a.id, 'UPDATE theme_versions SET gate_result = $3 WHERE store_id = $1 AND id = $2', [a.id, draft, JSON.stringify(GATE_PASSED)])).toMatch(/^23514/);
  });
});

describe('11.4: status transitions follow the table, nothing else', () => {
  it('draft -> passed -> published -> superseded -> published works', async () => {
    const v = await seedVersion(td, a.id);
    expect(await setStatus(a.id, v, 'passed', GATE_PASSED)).toBe('ok');
    expect(await setStatus(a.id, v, 'published')).toBe('ok');
    expect(await setStatus(a.id, v, 'superseded')).toBe('ok');
    expect(await setStatus(a.id, v, 'published')).toBe('ok');
    expect(await statusOf(td, a.id, v)).toBe('published');
  });

  it('every pair not in the table is refused', async () => {
    const all: readonly VersionFinal[] = ['draft', 'passed', 'failed', 'published', 'superseded'];
    const allowed = new Set(['draft>passed', 'draft>failed', 'passed>published', 'published>superseded', 'superseded>published']);
    let n = 0;
    for (const from of all) {
      for (const to of all) {
        if (from === to || allowed.has(`${from}>${to}`)) continue;
        // A store of its own each time: two published versions in one store are refused on their own.
        n += 1;
        const store = await seedStore(td, `pair-${n}-shop`);
        const v = await seedVersion(td, store.id, { final: from });
        const gate = to === 'failed' ? GATE_FAILED : to === 'draft' ? undefined : GATE_PASSED;
        const result = await setStatus(store.id, v, to, gate);
        expect(result, `${from} -> ${to}`).toMatch(/^23514/);
        expect(await statusOf(td, store.id, v)).toBe(from);
      }
    }
  });

  it('the gate result cannot be rewritten without a transition', async () => {
    const v = await seedVersion(td, a.id, { final: 'passed' });
    const other = { ...GATE_PASSED, ms: 999 };
    expect(await outcome(a.id, 'UPDATE theme_versions SET gate_result = $3 WHERE store_id = $1 AND id = $2', [a.id, v, JSON.stringify(other)])).toMatch(/^23514/);
  });
});

describe('versions and their files never change', () => {
  it('the app role may update status and gate_result only', async () => {
    const v = await seedVersion(td, a.id);
    const parent = await seedVersion(td, a.id);
    for (const [column, value] of [
      ['parent_id', parent],
      ['contract_version', 2],
      ['created_at', '2020-01-01T00:00:00Z'],
      ['id', newId()],
      ['store_id', b.id],
    ] as const) {
      const result = await outcome(a.id, `UPDATE theme_versions SET ${column} = $3 WHERE store_id = $1 AND id = $2`, [a.id, v, value]);
      expect(result, column).toMatch(/^42501/);
    }
  });

  it('even the superuser cannot change an immutable column: the trigger refuses', async () => {
    const v = await seedVersion(td, a.id);
    const parent = await seedVersion(td, a.id);
    for (const [column, value] of [
      ['parent_id', parent],
      ['contract_version', 2],
      ['created_at', '2020-01-01T00:00:00Z'],
    ] as const) {
      await expect(
        td.admin.query(`UPDATE theme_versions SET ${column} = $3 WHERE store_id = $1 AND id = $2`, [a.id, v, value]),
        column,
      ).rejects.toMatchObject({ code: '23001' });
    }
  });

  it('a file is not updated, and not deleted while its version exists', async () => {
    const v = await seedVersion(td, a.id, { files: { 'layout/theme.liquid': 'one' } });
    const update = "UPDATE theme_files SET content = 'two' WHERE store_id = $1 AND version_id = $2";
    expect(await outcome(a.id, update, [a.id, v])).toMatch(/^42501/);
    await expect(td.admin.query(update, [a.id, v])).rejects.toMatchObject({ code: '23001' });
    const remove = 'DELETE FROM theme_files WHERE store_id = $1 AND version_id = $2';
    expect(await outcome(a.id, remove, [a.id, v])).toMatch(/^42501/);
    await expect(td.admin.query(remove, [a.id, v])).rejects.toMatchObject({ code: '23001' });
    const r = await td.admin.query('SELECT content FROM theme_files WHERE version_id = $1', [v]);
    expect(r.rows).toEqual([{ content: 'one' }]);
  });

  it('files can be added to a draft only', async () => {
    const v = await seedVersion(td, a.id, { final: 'passed' });
    await expect(insertFile(td, a.id, v, 'sections/late.liquid', 'x')).rejects.toMatchObject({ code: '23001' });
    const failed = await seedVersion(td, a.id, { final: 'failed' });
    await expect(insertFile(td, a.id, failed, 'sections/late.liquid', 'x')).rejects.toMatchObject({ code: '23001' });
  });

  it('size and sha256 must describe the content, in bytes', async () => {
    const v = await seedVersion(td, a.id, { files: {} });
    const text = 'مرحبا';
    const insert = 'INSERT INTO theme_files (store_id, version_id, path, content, size, sha256) VALUES ($1, $2, $3, $4, $5, $6)';
    expect(await outcome(a.id, insert, [a.id, v, 'a.liquid', text, text.length, sha256Hex(text)])).toMatch(/^23514/);
    expect(await outcome(a.id, insert, [a.id, v, 'b.liquid', text, Buffer.byteLength(text), sha256Hex('other')])).toMatch(/^23514/);
    expect(await outcome(a.id, insert, [a.id, v, 'c.liquid', text, Buffer.byteLength(text), sha256Hex(text)])).toBe('ok');
    expect(await outcome(a.id, insert, [a.id, v, 'c.liquid', text, Buffer.byteLength(text), sha256Hex(text)])).toMatch(/^23505/);
    expect(await outcome(a.id, insert, [a.id, v, '', 'x', 1, sha256Hex('x')])).toMatch(/^23514/);
  });

  it('deleting a draft version takes its files with it; a published version cannot be deleted', async () => {
    const draft = await seedVersion(td, a.id, { files: { 'a.liquid': 'a', 'b.liquid': 'b' } });
    expect(await outcome(a.id, 'DELETE FROM theme_versions WHERE store_id = $1 AND id = $2', [a.id, draft])).toBe('ok');
    expect((await td.admin.query('SELECT 1 FROM theme_files WHERE version_id = $1', [draft])).rowCount).toBe(0);

    const live = await seedVersion(td, b.id, { final: 'published' });
    expect(await outcome(b.id, 'DELETE FROM theme_versions WHERE store_id = $1 AND id = $2', [b.id, live])).toMatch(/^23001/);
    expect(await statusOf(td, b.id, live)).toBe('published');
  });

  it('a superseded version can be deleted (retention) and takes its files along', async () => {
    const store = await seedStore(td, 'retention-shop');
    const old = await seedVersion(td, store.id, { final: 'superseded', files: { 'a.liquid': 'a' } });
    expect(await outcome(store.id, 'DELETE FROM theme_versions WHERE store_id = $1 AND id = $2', [store.id, old])).toBe('ok');
    expect((await td.admin.query('SELECT 1 FROM theme_files WHERE version_id = $1', [old])).rowCount).toBe(0);
  });
});

describe('retention and lineage', () => {
  it('deleting a parent clears the link in its children and leaves them otherwise untouched', async () => {
    const store = await seedStore(td, 'lineage-shop');
    const parent = await seedVersion(td, store.id, { final: 'superseded' });
    const child = await seedVersion(td, store.id, { parentId: parent, final: 'published' });
    expect(await outcome(store.id, 'DELETE FROM theme_versions WHERE store_id = $1 AND id = $2', [store.id, parent])).toBe('ok');
    const r = await td.admin.query('SELECT parent_id, status, store_id FROM theme_versions WHERE id = $1', [child]);
    expect(r.rows).toEqual([{ parent_id: null, status: 'published', store_id: store.id }]);
  });
});

describe('one published version per store', () => {
  it('a second published version in the same store is refused by a unique index', async () => {
    const store = await seedStore(td, 'gamma-shop');
    const first = await seedVersion(td, store.id, { final: 'published' });
    const second = await seedVersion(td, store.id, { final: 'passed' });
    expect(await setStatus(store.id, second, 'published')).toMatch(/^23505/);
    expect(await statusOf(td, store.id, first)).toBe('published');
    expect(await statusOf(td, store.id, second)).toBe('passed');
  });

  it('another store has its own published version', async () => {
    const one = await seedStore(td, 'delta-shop');
    const two = await seedStore(td, 'epsilon-shop');
    await seedVersion(td, one.id, { final: 'published' });
    await expect(seedVersion(td, two.id, { final: 'published' })).resolves.toBeTypeOf('string');
  });

  it('demote first, then promote, in one transaction, works', async () => {
    const store = await seedStore(td, 'zeta-shop');
    const first = await seedVersion(td, store.id, { final: 'published' });
    const second = await seedVersion(td, store.id, { final: 'passed' });
    await asStore(td.rawPool('arabfy_app'), store.id, async (c) => {
      await c.query("UPDATE theme_versions SET status = 'superseded' WHERE store_id = $1 AND id = $2", [store.id, first]);
      await c.query("UPDATE theme_versions SET status = 'published' WHERE store_id = $1 AND id = $2", [store.id, second]);
    });
    expect(await statusOf(td, store.id, first)).toBe('superseded');
    expect(await statusOf(td, store.id, second)).toBe('published');
  });
});

describe('versions belong to a store', () => {
  it('a parent from another store is refused by the composite foreign key', async () => {
    const foreign = await seedVersion(td, b.id);
    const result = await outcome(a.id, `INSERT INTO theme_versions (store_id, id, parent_id, status, contract_version) VALUES ($1, $2, $3, 'draft', 1)`, [a.id, newId(), foreign]);
    expect(result).toMatch(/^23503/);
  });

  it('a connection sees only its own store, and one with no store sees none and cannot write', async () => {
    const mine = await seedVersion(td, a.id);
    const theirs = await seedVersion(td, b.id);
    const pool = td.rawPool('arabfy_app');
    const seen = await asStore(pool, a.id, (c) => c.query<{ id: string }>('SELECT id FROM theme_versions'));
    expect(seen.rows.map((r) => r.id)).toContain(mine);
    expect(seen.rows.map((r) => r.id)).not.toContain(theirs);
    expect((await pool.query('SELECT 1 FROM theme_versions')).rowCount).toBe(0);
    expect((await pool.query('SELECT 1 FROM theme_files')).rowCount).toBe(0);
    await expect(
      pool.query(`INSERT INTO theme_versions (store_id, id, status, contract_version) VALUES ($1, $2, 'draft', 1)`, [a.id, newId()]),
    ).rejects.toMatchObject({ code: '42501' });
    // Writing a row of another store while holding the first store's id is refused too.
    expect(await outcome(a.id, `INSERT INTO theme_versions (store_id, id, status, contract_version) VALUES ($1, $2, 'draft', 1)`, [b.id, newId()])).toMatch(/^42501/);
  });

  it('the new tables are not owned by the app role and are isolated', async () => {
    const r = await td.admin.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; owner: string }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner
         FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
          AND c.relname IN ('theme_versions', 'theme_files', 'theme_state', 'preview_tokens') ORDER BY 1`,
    );
    expect(r.rows).toEqual(
      ['preview_tokens', 'theme_files', 'theme_state', 'theme_versions'].map((relname) => ({
        relname,
        relrowsecurity: true,
        relforcerowsecurity: true,
        owner: 'arabfy_migrator',
      })),
    );
  });
});
