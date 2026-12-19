// Every store is born with one default location (spec 15.1). PLT-7's full test,
// stock read and taken per location, is m4.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../../src/kernel/ids.ts';
import { createRig, makeStore, type Rig } from './kit.ts';

let rig: Rig;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

const locationsOf = (storeId: string) =>
  rig.td.db.withStore(storeId, async (tx) =>
    (await sql<{ id: string; name: string; is_default: boolean }>`SELECT id, name, is_default FROM locations ORDER BY created_at, id`.execute(tx)).rows,
  );

describe('the default location', () => {
  it('a new store has exactly one, and it is the default', async () => {
    const { store } = await makeStore(rig);
    const rows = await locationsOf(store.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ is_default: true });
  });

  it('two stores have each their own, and neither sees the other\'s', async () => {
    const a = await makeStore(rig);
    const b = await makeStore(rig);
    const [inA, inB] = [await locationsOf(a.store.id), await locationsOf(b.store.id)];
    expect(inA[0]?.id).not.toBe(inB[0]?.id);
    expect(inA).toHaveLength(1);
    expect(inB).toHaveLength(1);
  });

  it('a store cannot have a second default, and the default can be neither deleted nor demoted', async () => {
    const { store } = await makeStore(rig);
    const run = (query: ReturnType<typeof sql>) => rig.td.db.withStore(store.id, (tx) => query.execute(tx));
    await expect(
      run(sql`INSERT INTO locations (store_id, id, name, is_default, created_at) VALUES (${store.id}, ${newId()}, 'Second', true, now())`),
    ).rejects.toThrow(/locations_one_default_key/);
    await expect(run(sql`DELETE FROM locations WHERE store_id = ${store.id} AND is_default`)).rejects.toThrow(/default_protected/);
    await expect(run(sql`UPDATE locations SET is_default = false WHERE store_id = ${store.id}`)).rejects.toThrow(/default_protected/);
  });

  it('other locations can be added and removed, but cannot take over as the default', async () => {
    const { store } = await makeStore(rig);
    const extra = newId();
    const run = (query: ReturnType<typeof sql>) => rig.td.db.withStore(store.id, (tx) => query.execute(tx));
    await run(sql`INSERT INTO locations (store_id, id, name, created_at) VALUES (${store.id}, ${extra}, 'Warehouse', now())`);
    expect(await locationsOf(store.id)).toHaveLength(2);
    await expect(run(sql`UPDATE locations SET is_default = true WHERE store_id = ${store.id} AND id = ${extra}`)).rejects.toThrow(/default_protected|locations_one_default_key/);
    await run(sql`DELETE FROM locations WHERE store_id = ${store.id} AND id = ${extra}`);
    expect(await locationsOf(store.id)).toHaveLength(1);
  });

  it('a transaction for one store cannot write a location into another', async () => {
    const a = await makeStore(rig);
    const b = await makeStore(rig);
    await expect(
      rig.td.db.withStore(a.store.id, (tx) =>
        sql`INSERT INTO locations (store_id, id, name, created_at) VALUES (${b.store.id}, ${randomUUID()}, 'Sneaky', now())`.execute(tx),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('a refused creation leaves no location behind', async () => {
    await makeStore(rig, undefined, { subdomain: 'loc-taken' });
    const before = await rig.td.admin.query('SELECT count(*)::int AS n FROM locations');
    await expect(rig.service.createStore({ kind: 'account', id: randomUUID() }, { name: 'X', subdomain: 'loc-taken', currency: 'SAR' })).rejects.toThrow();
    expect(await rig.td.admin.query('SELECT count(*)::int AS n FROM locations')).toMatchObject({ rows: before.rows });
  });
});
