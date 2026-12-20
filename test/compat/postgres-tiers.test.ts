// The tier a store picked, kept by Postgres (migration 0023): it is read back after a restart
// (a new instance on the same database), it belongs to one store, and the platform's default
// stands in for a store that never chose.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { createPostgresTierChoices } from '../../src/modules/compat/infra/postgres-tier-choices.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
beforeAll(async () => {
  td = await createTestDatabase();
});
afterAll(async () => {
  await td.drop();
});

const clock = createFixedClock(new Date('2030-03-01T09:00:00.000Z'));

describe('the tier choice of a store', () => {
  it('is kept per store, changes in place, and is read back by a new instance', async () => {
    const [a, b, never] = [await insertStore(td, 'tier-a'), await insertStore(td, 'tier-b'), await insertStore(td, 'tier-c')];
    await createPostgresTierChoices(td.db, clock).set(a, 'balanced');
    await createPostgresTierChoices(td.db, clock).set(b, 'deep');
    await createPostgresTierChoices(td.db, clock).set(a, 'fast');
    const restarted = createPostgresTierChoices(td.db, clock);
    expect(await restarted.get(a)).toBe('fast');
    expect(await restarted.get(b)).toBe('deep');
    expect(await restarted.get(never)).toBeUndefined();
    expect(await restarted.many([a, b, never])).toEqual(new Map([[a, 'fast'], [b, 'deep']]));
    expect((await td.admin.query('SELECT count(*)::int AS n FROM store_build_settings')).rows[0]).toEqual({ n: 2 });
  });

  it('is invisible without a store and refuses a malformed id', async () => {
    const store = await insertStore(td, 'tier-d');
    await createPostgresTierChoices(td.db, clock).set(store, 'balanced');
    expect((await td.rawPool('arabfy_app').query('SELECT 1 FROM store_build_settings')).rowCount).toBe(0);
    await expect(createPostgresTierChoices(td.db, clock).set(store, 'Not A Tier!')).rejects.toThrow();
  });
});
