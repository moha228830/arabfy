// EVT-1: two events written in order and committed in reverse order; the
// reader loses neither. A naive "id > last seen" reader is run on the same
// data to prove the scenario really does lose an event, so this test bites.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { appendEvent, createDispatcher } from '../../src/kernel/events/index.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let storeId: string;

beforeAll(async () => {
  td = await createTestDatabase();
  storeId = await insertStore(td, 'order-a');
});

afterAll(async () => {
  await td.drop();
});

function gate(): { promise: Promise<void>; open(): void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { promise, open: () => resolve() };
}

async function naiveRead(after: string | undefined): Promise<string[]> {
  const result = await td.db.withPlatform((tx) =>
    after === undefined
      ? sql<{ id: string }>`SELECT id FROM outbox_events ORDER BY id`.execute(tx)
      : sql<{ id: string }>`SELECT id FROM outbox_events WHERE id > ${after} ORDER BY id`.execute(tx),
  );
  return result.rows.map((r) => r.id);
}

describe('EVT-1: events committed out of order are never lost', () => {
  it('delivers both events, even though the later one committed first', async () => {
    const delivered: string[] = [];
    const clock = createFixedClock('2030-01-01T00:00:00Z');
    const dispatcher = createDispatcher({ db: td.db, clock });
    dispatcher.register({
      name: 'recorder',
      delivery: 'every',
      handle: ({ event }) => {
        delivered.push(event.entityId);
        return Promise.resolve();
      },
    });

    const first = randomUUID();
    const second = randomUUID();
    const firstWritten = gate();
    const releaseFirst = gate();

    // Transaction 1 writes event 1 (so it holds the older transaction id) and stays open.
    let firstEventId = '';
    const tx1 = td.db.withStore(storeId, async (tx) => {
      firstEventId = await appendEvent(tx, {
        type: 'order.created',
        entityType: 'order',
        entityId: first,
        entityVersion: 1,
      });
      firstWritten.open();
      await releaseFirst.promise;
    });
    await firstWritten.promise;

    // Transaction 2 writes event 2 afterwards and commits BEFORE transaction 1.
    const secondEventId = await td.db.withStore(storeId, (tx) =>
      appendEvent(tx, { type: 'order.created', entityType: 'order', entityId: second, entityVersion: 1 }),
    );
    expect(secondEventId > firstEventId).toBe(true);

    // The naive reader sees only event 2 and moves its cursor past event 1.
    const naiveFirstPass = await naiveRead(undefined);
    expect(naiveFirstPass).toEqual([secondEventId]);

    // The real reader must not hand out event 2 while an older writer is still open.
    const early = await dispatcher.runOnce();
    expect(early.delivered).toBe(0);
    expect(delivered).toEqual([]);

    releaseFirst.open();
    await tx1;

    // The naive reader now loses event 1 for good: its id is below the cursor.
    const naiveSecondPass = await naiveRead(naiveFirstPass.at(-1));
    expect(naiveSecondPass).toEqual([]);

    // The real reader delivers both.
    const late = await dispatcher.runOnce();
    expect(late.delivered).toBe(2);
    expect(delivered.toSorted()).toEqual([first, second].toSorted());
  });
});
