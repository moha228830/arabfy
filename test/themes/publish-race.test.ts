// THM-12 (spec 11.4): two publishes at the same moment in one store leave
// exactly one published version. Two guards hold it, and each is tried on its
// own: the unique partial index of migration 0004 (the database refuses a
// second published version whatever the code does), and the row lock on the
// store's theme state (publishes take turns, so neither is refused for nothing).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createThemePublisher, type Recheck, type ThemePublisher } from '../../src/modules/themes/application/publish.ts';
import { createPostgresPublishStore } from '../../src/modules/themes/infra/postgres-publish-store.ts';
import { asStore, seedStore, seedVersion, type SeededStore } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let publisher: ThemePublisher;

/** A re-check that takes a different moment each time, so the publishes really interleave. */
const jitter: Recheck = async () => {
  await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 25)));
  return { passed: true };
};

beforeAll(async () => {
  td = await createTestDatabase({ poolMax: 20 });
  publisher = createThemePublisher({ store: createPostgresPublishStore(td.db), recheck: jitter });
});

afterAll(async () => {
  await td.drop();
});

async function statuses(store: SeededStore): Promise<Map<string, string>> {
  const r = await td.admin.query<{ id: string; status: string }>('SELECT id, status FROM theme_versions WHERE store_id = $1', [store.id]);
  return new Map(r.rows.map((row) => [row.id, row.status]));
}

const publishedIn = (all: ReadonlyMap<string, string>): string[] => [...all].filter(([, status]) => status === 'published').map(([id]) => id);

describe('THM-12: concurrent publishes leave exactly one published version', () => {
  it('two at once, over many rounds, each in a fresh store', async () => {
    for (let round = 0; round < 15; round += 1) {
      const store = await seedStore(td, `race-two-${round}`);
      const live = await seedVersion(td, store.id, { final: 'published' });
      const x = await seedVersion(td, store.id, { final: 'passed' });
      const y = await seedVersion(td, store.id, { final: 'passed' });
      const results = await Promise.all([publisher.publish(store.id, x), publisher.publish(store.id, y)]);
      expect(results.map((r) => r.ok), `round ${round}`).toEqual([true, true]);
      const all = await statuses(store);
      const published = publishedIn(all);
      expect(published, `round ${round}`).toHaveLength(1);
      expect([x, y]).toContain(published[0]);
      // The loser of the race was published a moment, then superseded; nothing is left in between.
      expect([...all.values()].filter((s) => s !== 'published' && s !== 'superseded')).toEqual([]);
      expect(all.get(live)).toBe('superseded');
    }
  });

  it('a crowd at once: publishes and rollbacks together leave one published version', async () => {
    const store = await seedStore(td, 'race-crowd');
    const old = await seedVersion(td, store.id, { final: 'superseded' });
    const live = await seedVersion(td, store.id, { final: 'published' });
    const fresh: string[] = [];
    for (let i = 0; i < 8; i += 1) fresh.push(await seedVersion(td, store.id, { final: 'passed' }));
    const results = await Promise.all([...fresh.map((id) => publisher.publish(store.id, id)), publisher.rollback(store.id, old)]);
    // Every contender either won its turn or found the world moved; none threw, none left two.
    for (const result of results) expect(result.ok || result.reason === 'not_publishable').toBe(true);
    const all = await statuses(store);
    expect(publishedIn(all)).toHaveLength(1);
    expect(all.size).toBe(fresh.length + 2);
    expect([live, old, ...fresh].every((id) => all.has(id))).toBe(true);
  });

  it('the first publish of a store with no theme state yet, raced', async () => {
    for (let round = 0; round < 10; round += 1) {
      const store = await seedStore(td, `race-first-${round}`);
      const x = await seedVersion(td, store.id, { final: 'passed' });
      const y = await seedVersion(td, store.id, { final: 'passed' });
      const z = await seedVersion(td, store.id, { final: 'passed' });
      await Promise.all([x, y, z].map((id) => publisher.publish(store.id, id)));
      expect(publishedIn(await statuses(store)), `round ${round}`).toHaveLength(1);
    }
  });
});

describe('THM-12: the database refuses a second published version on its own', () => {
  it('a unique partial index on the store, for a writer that takes no lock', async () => {
    const index = await td.admin.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'theme_versions_one_published_idx'`);
    expect(index.rows[0]?.indexdef).toMatch(/UNIQUE INDEX .*\(store_id\) WHERE \(?status = 'published'/u);

    const store = await seedStore(td, 'race-index');
    await seedVersion(td, store.id, { final: 'published' });
    const other = await seedVersion(td, store.id, { final: 'passed' });
    const failure = await asStore(td.rawPool('arabfy_app'), store.id, (c) =>
      c.query(`UPDATE theme_versions SET status = 'published' WHERE store_id = $1 AND id = $2`, [store.id, other]),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: '23505' });
    expect(publishedIn(await statuses(store))).toHaveLength(1);
  });

  it('two writers with no lock at all: the second one is refused, never both published', async () => {
    const store = await seedStore(td, 'race-nolock');
    const x = await seedVersion(td, store.id, { final: 'passed' });
    const y = await seedVersion(td, store.id, { final: 'passed' });
    const pool = td.rawPool('arabfy_app', 2);
    const publish = (id: string): Promise<'published' | 'refused'> =>
      asStore(pool, store.id, async (c) => {
        await c.query(`UPDATE theme_versions SET status = 'published' WHERE store_id = $1 AND id = $2`, [store.id, id]);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }).then(
        () => 'published' as const,
        () => 'refused' as const,
      );
    const outcomes = (await Promise.all([publish(x), publish(y)])).toSorted();
    expect(outcomes).toEqual(['published', 'refused']);
    expect(publishedIn(await statuses(store))).toHaveLength(1);
  });
});

/** Takes the store's theme state row lock on a connection of its own, like a publish in progress; `release` commits. */
async function holdLock(store: SeededStore): Promise<() => Promise<void>> {
  const client = await td.rawPool('arabfy_app', 3).connect();
  await client.query('BEGIN');
  await client.query("SELECT set_config('app.store_id', $1, true)", [store.id]);
  await client.query('INSERT INTO theme_state (store_id) VALUES ($1) ON CONFLICT (store_id) DO NOTHING', [store.id]);
  await client.query('SELECT 1 FROM theme_state WHERE store_id = $1 FOR UPDATE', [store.id]);
  return async () => {
    await client.query('COMMIT');
    client.release();
  };
}

describe('THM-12: publishes in one store take turns under the theme state lock', () => {
  it('a publish waits while another transaction holds the lock, and runs when it lets go', async () => {
    const store = await seedStore(td, 'race-lock');
    const x = await seedVersion(td, store.id, { final: 'passed' });
    // The row already exists, so what the publish waits on is the row lock itself, not the first insert.
    await td.admin.query('INSERT INTO theme_state (store_id) VALUES ($1)', [store.id]);
    const release = await holdLock(store);
    let settled = false;
    const waiting = publisher.publish(store.id, x).finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(settled).toBe(false);
    expect(publishedIn(await statuses(store))).toEqual([]);
    await release();
    expect(await waiting).toMatchObject({ ok: true, versionId: x });
    expect(publishedIn(await statuses(store))).toEqual([x]);
  });

  it("another store's publish does not wait for it", async () => {
    const mine = await seedStore(td, 'race-lock-mine');
    const theirs = await seedStore(td, 'race-lock-theirs');
    const v = await seedVersion(td, theirs.id, { final: 'passed' });
    const release = await holdLock(mine);
    try {
      expect(await publisher.publish(theirs.id, v)).toMatchObject({ ok: true });
    } finally {
      await release();
    }
  });
});
