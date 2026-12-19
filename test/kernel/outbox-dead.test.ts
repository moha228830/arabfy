// NTF-2: an event that fails 5 times goes to the dead list, is retried by hand,
// and never stops other events.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { AppError } from '../../src/kernel/errors.ts';
import { appendEvent, createDispatcher } from '../../src/kernel/events/index.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let storeId: string;

beforeAll(async () => {
  td = await createTestDatabase();
  storeId = await insertStore(td, 'dead-a');
});

afterAll(async () => {
  await td.drop();
});

function write(entityId: string): Promise<string> {
  return td.db.withStore(storeId, (tx) =>
    appendEvent(tx, { type: 'order.created', entityType: 'order', entityId, entityVersion: 1 }),
  );
}

interface Row {
  attempts: number;
  dead_at: Date | null;
  done_at: Date | null;
  last_error: string | null;
  next_attempt_at: Date;
}

async function row(eventId: string): Promise<Row> {
  const r = await td.admin.query<Row>(
    'SELECT attempts, dead_at, done_at, last_error, next_attempt_at FROM outbox_events WHERE id = $1',
    [eventId],
  );
  const found = r.rows[0];
  if (found === undefined) throw new Error('no such event');
  return found;
}

describe('NTF-2: dead letters', () => {
  it('fails 5 times, goes dead, does not block later events, and a manual retry delivers it', async () => {
    const clock = createFixedClock('2030-01-01T00:00:00Z');
    const dispatcher = createDispatcher({ db: td.db, clock });
    const poison = randomUUID();
    let broken = true;
    const delivered: string[] = [];
    let poisonCalls = 0;
    dispatcher.register({
      name: 'mailer',
      delivery: 'every',
      handle: ({ event }) => {
        if (event.entityId === poison) {
          poisonCalls += 1;
          if (broken) return Promise.reject(new Error('smtp down for ahmed@example.com'));
        }
        delivered.push(event.entityId);
        return Promise.resolve();
      },
    });

    const poisonEvent = await write(poison);

    for (let round = 1; round <= 5; round += 1) {
      const summary = await dispatcher.runOnce();
      expect(summary.failed + summary.dead).toBe(1);
      const state = await row(poisonEvent);
      expect(state.attempts).toBe(round);
      expect(state.done_at).toBeNull();
      if (round < 5) {
        expect(state.dead_at).toBeNull();
        // Backoff: not due again until the clock moves past next_attempt_at.
        expect(state.next_attempt_at.getTime()).toBeGreaterThan(clock.now().getTime());
        expect((await dispatcher.runOnce()).failed).toBe(0);
        clock.set(state.next_attempt_at);
      }
    }
    expect(poisonCalls).toBe(5);
    const dead = await row(poisonEvent);
    expect(dead.dead_at).not.toBeNull();
    // The error is kept as a code, never as the message (it may carry personal data).
    expect(dead.last_error).toBe('Error');
    expect(await dispatcher.listDead(storeId)).toMatchObject([{ id: poisonEvent, attempts: 5 }]);

    // A dead event is not delivered again, and later events still flow.
    const later = randomUUID();
    await write(later);
    clock.advance(24 * 3600 * 1000);
    const summary = await dispatcher.runOnce();
    expect(summary.delivered).toBe(1);
    expect(delivered).toEqual([later]);
    expect(poisonCalls).toBe(5);

    // Manual retry: the fault is fixed, the event is delivered.
    broken = false;
    expect(await dispatcher.retryDead(storeId, poisonEvent)).toBe(true);
    expect(await dispatcher.retryDead(storeId, poisonEvent)).toBe(false);
    await dispatcher.runOnce();
    expect(delivered).toEqual([later, poison]);
    const done = await row(poisonEvent);
    expect(done.done_at).not.toBeNull();
    expect(done.dead_at).toBeNull();
    expect(await dispatcher.listDead(storeId)).toEqual([]);
  });

  it('keeps an AppError code as the last error', async () => {
    const clock = createFixedClock('2031-02-01T00:00:00Z');
    const dispatcher = createDispatcher({ db: td.db, clock });
    dispatcher.register({
      name: 'coded',
      delivery: 'every',
      handle: () => Promise.reject(new AppError('unavailable', 'mail.provider_down')),
    });
    const id = await write(randomUUID());
    await dispatcher.runOnce();
    expect((await row(id)).last_error).toBe('mail.provider_down');
  });

  it('a failure rolls back what the consumer wrote in that attempt', async () => {
    const clock = createFixedClock('2032-03-01T00:00:00Z');
    const dispatcher = createDispatcher({ db: td.db, clock });
    const marker = randomUUID();
    dispatcher.register({
      name: 'writer',
      delivery: 'every',
      handle: async ({ tx, event }) => {
        await appendEvent(tx, { type: 'order.confirmed', entityType: 'order', entityId: marker, entityVersion: 1 });
        if (event.entityId !== marker) throw new Error('boom');
      },
    });
    await write(randomUUID());
    await dispatcher.runOnce();
    const r = await td.admin.query('SELECT 1 FROM outbox_events WHERE entity_id = $1', [marker]);
    expect(r.rowCount).toBe(0);
  });
});
