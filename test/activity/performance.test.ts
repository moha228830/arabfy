// The newest page of a store with a million audit lines (spec 18.13, ACT-5): read through row level security on the
// index of 0192, by keyset. The seed is written straight into the table; the reader is the application's own.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createActivityService, PAGE_SIZE } from '../../src/modules/activity/index.ts';
import { createPostgresActivityReader } from '../../src/modules/activity/infra/postgres-activity.ts';
import { createRig, makeStore, ownerActor, type Rig } from '../stores/kit.ts';

const LINES = 1_000_000;
const LIMIT_MS = 200;

let rig: Rig;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

describe('a store with a million audit lines', () => {
  it('answers its newest page, and the page after it, in under 200 ms', async () => {
    const { owner, store } = await makeStore(rig);
    await rig.td.admin.query(
      `INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, outcome, created_at)
       SELECT $1, gen_random_uuid(), $2, 'owner', 'PATCH /v1/stores/:storeId/catalog/products/:productId', 'route', 'ok', timestamptz '2027-01-01' - (n || ' seconds')::interval
         FROM generate_series(1, $3::int) AS n`,
      [store.id, owner.id, LINES],
    );
    await rig.td.admin.query('ANALYZE audit_log');
    const service = createActivityService({ reader: createPostgresActivityReader(rig.td.db), zoneOf: () => 'Asia/Riyadh', people: () => Promise.resolve(new Map()) });
    const actor = ownerActor(owner, store.id);
    // One run to open the connections and warm the cache, then the measured ones.
    await service.page(actor, {});
    const times: number[] = [];
    let next: string | null = null;
    for (let i = 0; i < 5; i += 1) {
      const started = performance.now();
      const page: Awaited<ReturnType<typeof service.page>> = await service.page(actor, next === null ? {} : { cursor: next });
      times.push(performance.now() - started);
      expect(page.entries).toHaveLength(PAGE_SIZE);
      next = page.next;
    }
    const worst = Math.max(...times);
    process.stdout.write(`ACT-5: ${String(LINES)} lines, pages took ${times.map((t) => t.toFixed(1)).join(', ')} ms\n`);
    expect(worst).toBeLessThan(LIMIT_MS);
    const plan = await rig.td.admin.query<{ 'QUERY PLAN': string }>(
      'EXPLAIN SELECT id FROM audit_log WHERE store_id = $1 ORDER BY created_at DESC, id DESC LIMIT 51',
      [store.id],
    );
    expect(plan.rows.map((r) => r['QUERY PLAN']).join('\n')).toContain('audit_log_activity_idx');
  }, 600_000);
});
