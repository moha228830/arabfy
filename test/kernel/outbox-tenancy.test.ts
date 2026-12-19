// Cross-store: a dispatcher run for store A never hands store B's event to a
// consumer context of store A, and every delivery runs inside the event's own
// store (RLS on the consumer's transaction matches the event).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { currentStoreId } from '../../src/kernel/db/index.ts';
import { appendEvent, createDispatcher } from '../../src/kernel/events/index.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let storeA: string;
let storeB: string;
let eventA: string;
let eventB: string;

beforeAll(async () => {
  td = await createTestDatabase();
  storeA = await insertStore(td, 'tenant-a');
  storeB = await insertStore(td, 'tenant-b');
  const write = (store: string) =>
    td.db.withStore(store, (tx) =>
      appendEvent(tx, { type: 'order.created', entityType: 'order', entityId: randomUUID(), entityVersion: 1 }),
    );
  eventA = await write(storeA);
  eventB = await write(storeB);
});

afterAll(async () => {
  await td.drop();
});

interface Delivery {
  readonly eventId: string;
  readonly eventStore: string;
  readonly contextStore: string | undefined;
  readonly visible: string[];
}

describe('cross-store delivery', () => {
  it('a run scoped to store A never delivers store B events', async () => {
    const deliveries: Delivery[] = [];
    const dispatcher = createDispatcher({ db: td.db, clock: createFixedClock('2030-01-01T00:00:00Z') });
    dispatcher.register({
      name: 'recorder',
      delivery: 'every',
      handle: async ({ tx, event }) => {
        const rows = await sql<{ id: string }>`SELECT id FROM outbox_events`.execute(tx);
        deliveries.push({
          eventId: event.id,
          eventStore: event.storeId,
          contextStore: currentStoreId(),
          visible: rows.rows.map((r) => r.id),
        });
      },
    });
    const summary = await dispatcher.runOnce({ storeId: storeA });
    expect(summary.delivered).toBe(1);
    expect(deliveries).toEqual([{ eventId: eventA, eventStore: storeA, contextStore: storeA, visible: [eventA] }]);
    const b = await td.admin.query('SELECT done_at FROM outbox_events WHERE id = $1', [eventB]);
    expect(b.rows[0]).toEqual({ done_at: null });
  });

  it('an unscoped run delivers each event inside its own store only', async () => {
    const deliveries: Delivery[] = [];
    const dispatcher = createDispatcher({ db: td.db, clock: createFixedClock('2030-01-01T00:00:00Z') });
    dispatcher.register({
      name: 'recorder',
      delivery: 'every',
      handle: async ({ tx, event }) => {
        const rows = await sql<{ id: string }>`SELECT id FROM outbox_events`.execute(tx);
        deliveries.push({
          eventId: event.id,
          eventStore: event.storeId,
          contextStore: currentStoreId(),
          visible: rows.rows.map((r) => r.id),
        });
      },
    });
    await dispatcher.runOnce();
    expect(deliveries).toEqual([{ eventId: eventB, eventStore: storeB, contextStore: storeB, visible: [eventB] }]);
  });

  it('retryDead and listDead cannot reach another store\'s events', async () => {
    const dispatcher = createDispatcher({ db: td.db, clock: createFixedClock('2030-01-01T00:00:00Z') });
    await td.admin.query('UPDATE outbox_events SET dead_at = now(), done_at = NULL, attempts = 5 WHERE id = $1', [eventB]);
    expect(await dispatcher.listDead(storeA)).toEqual([]);
    expect(await dispatcher.retryDead(storeA, eventB)).toBe(false);
    expect(await dispatcher.listDead(storeB)).toHaveLength(1);
  });
});
