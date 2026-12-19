// The render thread's kept connection (spec 11.6, "one connection per render
// thread"): reused between renders, never shared between two at once, never
// carrying one render's store into the next, discarded when it is in doubt, and
// gone with its thread if the thread is killed in the middle of a transaction.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import { closeKeptRenderConnection, openRenderSession, type RenderSession } from '../../src/modules/themes/infra/data/render-session.ts';
import { renderRequest, themeWithSection } from '../support/fake-storefront.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { seedProduct, seedStore, type SeededStore } from './db-seed.ts';

let td: TestDatabase;
let a: SeededStore;
let b: SeededStore;
let config: { database: string };

beforeAll(async () => {
  td = await createTestDatabase();
  config = { database: td.name };
  a = await seedStore(td, 'session-a');
  b = await seedStore(td, 'session-b');
  await seedProduct(td, a.id, { handle: 'only-in-a' });
  await seedProduct(td, a.id, { handle: 'also-in-a' });
  await seedProduct(td, b.id, { handle: 'only-in-b' });
});

afterAll(async () => {
  await closeKeptRenderConnection();
  await td.drop();
});

const KEEP = { persistent: true } as const;

async function pidOf(session: RenderSession): Promise<number> {
  const r = await session.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return r.rows[0]?.pid ?? 0;
}

interface Activity {
  readonly pid: number;
  readonly state: string | null;
  readonly xact_start: Date | null;
}

async function renderActivity(): Promise<Activity[]> {
  const r = await td.admin.query<Activity>(
    `SELECT pid, state, xact_start FROM pg_stat_activity WHERE usename = 'arabfy_render' AND datname = $1`,
    [td.name],
  );
  return r.rows;
}

/** The server notices a closed socket a moment later: wait for the wanted state, up to three seconds. */
async function settles(wanted: (rows: Activity[]) => boolean): Promise<Activity[]> {
  let rows = await renderActivity();
  for (let i = 0; i < 60 && !wanted(rows); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    rows = await renderActivity();
  }
  return rows;
}

async function handles(store: SeededStore): Promise<string[]> {
  const o = await openPostgresStorefrontWith(config, store.id, 'ar', KEEP);
  try {
    return (await o.data.allProducts({ page: 1, pageSize: 48 })).items.map((p) => p.handle).toSorted();
  } finally {
    await o.close();
  }
}

describe('the kept connection', () => {
  it('is the same backend for consecutive renders, and idle outside a transaction between them', async () => {
    await closeKeptRenderConnection();
    const first = await openRenderSession(config, a.id, KEEP);
    const pid = await pidOf(first);
    await first.close();

    const between = await settles((rows) => rows.some((r) => r.pid === pid && r.state === 'idle'));
    expect(between.find((r) => r.pid === pid)).toMatchObject({ state: 'idle', xact_start: null });

    for (const store of [b, a, b]) {
      const next = await openRenderSession(config, store.id, KEEP);
      expect(await pidOf(next)).toBe(pid);
      await next.close();
    }
    expect((await renderActivity()).map((r) => r.pid)).toEqual([pid]);
  });

  it('a second render right after another store sees only its own store', async () => {
    expect(await handles(a)).toEqual(['also-in-a', 'only-in-a']);
    expect(await handles(b)).toEqual(['only-in-b']);
    expect(await handles(a)).toEqual(['also-in-a', 'only-in-a']);
  });

  it('each render starts with only its own store set, and ends with none left on the connection', async () => {
    const one = await openRenderSession(config, a.id, KEEP);
    const pid = await pidOf(one);
    await one.close();
    const two = await openRenderSession(config, b.id, KEEP);
    expect(await pidOf(two)).toBe(pid);
    const r = await two.query<{ store: string; ro: string; iso: string }>(
      `SELECT current_setting('app.store_id') AS store, current_setting('transaction_read_only') AS ro,
              current_setting('transaction_isolation') AS iso`,
    );
    expect(r.rows).toEqual([{ store: b.id, ro: 'on', iso: 'repeatable read' }]);
    await two.close();
    // Outside any render the setting is empty again (the transaction-local value is gone).
    const peek = await td.admin.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_stat_activity WHERE pid = $1 AND state = 'idle'`,
      [pid],
    );
    expect(Number(peek.rows[0]?.n)).toBe(1);
  });

  it('is never used by two renders at once: a second open gets a connection of its own', async () => {
    const one = await openRenderSession(config, a.id, KEEP);
    const two = await openRenderSession(config, b.id, KEEP);
    expect(await pidOf(one)).not.toBe(await pidOf(two));
    const [seenByOne, seenByTwo] = await Promise.all([
      one.query<{ store: string }>(`SELECT current_setting('app.store_id') AS store`),
      two.query<{ store: string }>(`SELECT current_setting('app.store_id') AS store`),
    ]);
    expect(seenByOne.rows[0]?.store).toBe(a.id);
    expect(seenByTwo.rows[0]?.store).toBe(b.id);
    await Promise.all([one.close(), two.close()]);
    // Only the thread's own connection stays; the extra one ended with its render.
    const left = await settles((rows) => rows.length === 1);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ state: 'idle' });
  });

  it('a render that failed a statement does not hand its connection on', async () => {
    const bad = await openRenderSession(config, a.id, KEEP);
    const badPid = await pidOf(bad);
    await expect(bad.query('SELECT 1 / 0')).rejects.toMatchObject({ code: '22012' });
    await bad.close();
    const gone = await settles((rows) => !rows.some((r) => r.pid === badPid));
    expect(gone.some((r) => r.pid === badPid)).toBe(false);

    const fresh = await openRenderSession(config, b.id, KEEP);
    expect(await pidOf(fresh)).not.toBe(badPid);
    await fresh.close();
  });

  it('a connection the server dropped while it idled is replaced without the render noticing', async () => {
    const one = await openRenderSession(config, a.id, KEEP);
    const pid = await pidOf(one);
    await one.close();
    await td.admin.query('SELECT pg_terminate_backend($1)', [pid]);
    const next = await openRenderSession(config, b.id, KEEP);
    expect(await pidOf(next)).not.toBe(pid);
    const r = await next.query<{ store: string }>(`SELECT current_setting('app.store_id') AS store`);
    expect(r.rows[0]?.store).toBe(b.id);
    await next.close();
  });

  it('an open whose set_config failed reads nothing, and its connection is not kept', async () => {
    await closeKeptRenderConnection();
    const warm = await openRenderSession(config, a.id, KEEP);
    const warmPid = await pidOf(warm);
    await warm.close();

    await td.admin.query('REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC');
    try {
      await expect(openRenderSession(config, a.id, KEEP)).rejects.toMatchObject({ code: '42501' });
      await expect(openPostgresStorefrontWith(config, a.id, 'ar', KEEP)).rejects.toMatchObject({ code: '42501' });
    } finally {
      await td.admin.query('GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO PUBLIC');
    }
    // Nothing was left in a transaction, and the connection that failed is gone.
    const after = await settles((rows) => rows.length === 0);
    expect(after).toEqual([]);

    const healthy = await openRenderSession(config, b.id, KEEP);
    expect(await pidOf(healthy)).not.toBe(warmPid);
    const r = await healthy.query<{ store: string }>(`SELECT current_setting('app.store_id') AS store`);
    expect(r.rows[0]?.store).toBe(b.id);
    await healthy.close();
  });

  it('a session that is not asked to persist ends its connection at close, and leaves the kept one alone', async () => {
    await closeKeptRenderConnection();
    const kept = await openRenderSession(config, a.id, KEEP);
    const keptPid = await pidOf(kept);
    await kept.close();
    const own = await openRenderSession(config, a.id);
    const ownPid = await pidOf(own);
    expect(ownPid).not.toBe(keptPid);
    await own.close();
    const rows = await settles((r) => !r.some((x) => x.pid === ownPid));
    expect(rows.map((r) => r.pid)).toEqual([keptPid]);
  });

  it('closeKeptRenderConnection ends an idle kept connection and leaves none behind', async () => {
    const one = await openRenderSession(config, a.id, KEEP);
    await one.close();
    await closeKeptRenderConnection();
    expect(await settles((rows) => rows.length === 0)).toEqual([]);
  });

  it('a different database is not served by the kept connection of another', async () => {
    const other = await createTestDatabase();
    try {
      const mine = await openRenderSession(config, a.id, KEEP);
      const minePid = await pidOf(mine);
      await mine.close();
      const theirs = await openRenderSession({ database: other.name }, a.id, KEEP);
      const where = await theirs.query<{ db: string }>('SELECT current_database() AS db');
      expect(where.rows[0]?.db).toBe(other.name);
      expect(await pidOf(theirs)).not.toBe(minePid);
      await theirs.close();
      await closeKeptRenderConnection();
    } finally {
      await other.drop();
    }
  });
});

describe('a killed render thread leaves nothing open', () => {
  it('terminating the worker in the middle of a render drops its connection and its transaction', async () => {
    await closeKeptRenderConnection();
    const previous = process.env['PGDATABASE'];
    process.env['PGDATABASE'] = td.name;
    // The real data module (the default), on this test's database; a loop that outlives the 300 ms kill timer.
    const pool = createRenderPool({
      size: 1,
      renderTimeoutMs: 300,
      liquidLimits: { renderLimit: Infinity, memoryLimit: Infinity, parseLimit: 1_000_000 },
    });
    try {
      await pool.ready();
      const request = (body: string, id: string) =>
        renderRequest(themeWithSection(body), { themeVersionId: id, data: { kind: 'store', storeId: a.id } });
      // One render that finishes: the worker now holds a kept, idle connection.
      expect((await pool.render(request('fine', 'ok'))).ok).toBe(true);
      const idle = await settles((rows) => rows.length === 1 && rows[0]?.state === 'idle');
      expect(idle).toHaveLength(1);

      // The next one opens its transaction and then spins until the pool kills the thread.
      const killed = await pool.render(request('{% for i in (1..100000000) %}{% endfor %}', 'loop'));
      expect(killed).toMatchObject({ ok: false, failure: { kind: 'timeout' } });
      expect(pool.stats().killed).toBe(1);

      const after = await settles((rows) => rows.length === 0);
      expect(after.filter((r) => r.state === 'idle in transaction')).toEqual([]);
      expect(after).toEqual([]);
    } finally {
      await pool.close();
      if (previous === undefined) delete process.env['PGDATABASE'];
      else process.env['PGDATABASE'] = previous;
    }
  }, 60_000);
});
