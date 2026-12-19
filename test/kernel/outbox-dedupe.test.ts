// At-least-once delivery with consumer-side dedupe: an event delivered twice is
// processed once per consumer; a 'latest' consumer ignores an older entity version
// than it already processed, an 'every' consumer never does. NTF-1's "sent once even if delivered twice"
// rests on this.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { appendEvent, createDispatcher } from '../../src/kernel/events/index.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let storeId: string;

beforeAll(async () => {
  td = await createTestDatabase();
  storeId = await insertStore(td, 'dedupe-a');
});

afterAll(async () => {
  await td.drop();
});

function write(entityId: string, entityVersion: number, type = 'order.status_changed'): Promise<string> {
  return td.db.withStore(storeId, (tx) => appendEvent(tx, { type, entityType: 'order', entityId, entityVersion }));
}

describe('dedupe', () => {
  it('an event delivered twice is processed once per consumer', async () => {
    const clock = createFixedClock('2030-01-01T00:00:00Z');
    const dispatcher = createDispatcher({ db: td.db, clock });
    const calls: string[] = [];
    for (const name of ['mailer', 'panel']) {
      dispatcher.register({
        name,
        delivery: 'every',
        handle: () => {
          calls.push(name);
          return Promise.resolve();
        },
      });
    }
    const id = await write(randomUUID(), 1);
    await dispatcher.runOnce();
    expect(calls.toSorted()).toEqual(['mailer', 'panel']);

    // Redelivery: the event row is put back as if the "done" write had been lost.
    await td.admin.query('UPDATE outbox_events SET done_at = NULL, next_attempt_at = $2 WHERE id = $1', [
      id,
      clock.now(),
    ]);
    const second = await dispatcher.runOnce();
    expect(second.delivered).toBe(1);
    expect(calls.toSorted()).toEqual(['mailer', 'panel']);
    const marks = await td.admin.query('SELECT 1 FROM outbox_processed WHERE event_id = $1', [id]);
    expect(marks.rowCount).toBe(2);
  });

  it('a consumer that already succeeded is not run again when a sibling failed', async () => {
    const clock = createFixedClock('2030-01-02T00:00:00Z');
    const dispatcher = createDispatcher({ db: td.db, clock });
    let goodCalls = 0;
    let flakyOk = false;
    dispatcher.register({
      name: 'good',
      delivery: 'every',
      handle: () => {
        goodCalls += 1;
        return Promise.resolve();
      },
    });
    dispatcher.register({
      name: 'flaky',
      delivery: 'every',
      handle: () => (flakyOk ? Promise.resolve() : Promise.reject(new Error('later'))),
    });
    const id = await write(randomUUID(), 1);
    await dispatcher.runOnce();
    flakyOk = true;
    clock.advance(3600_000);
    await dispatcher.runOnce();
    expect(goodCalls).toBe(1);
    const r = await td.admin.query<{ done_at: Date | null }>('SELECT done_at FROM outbox_events WHERE id = $1', [id]);
    expect(r.rows[0]?.done_at).not.toBeNull();
  });

  it('an older entity version than the consumer already processed is ignored', async () => {
    const clock = createFixedClock('2030-01-03T00:00:00Z');
    const dispatcher = createDispatcher({ db: td.db, clock });
    const seen: number[] = [];
    dispatcher.register({
      name: 'sync',
      delivery: 'latest',
      handle: ({ event }) => {
        seen.push(event.entityVersion);
        return Promise.resolve();
      },
    });
    const order = randomUUID();
    await write(order, 5);
    await dispatcher.runOnce();
    const stale = await write(order, 3);
    const equalOrNewer = await write(order, 6);
    const summary = await dispatcher.runOnce();
    expect(seen).toEqual([5, 6]);
    expect(summary).toMatchObject({ delivered: 1, ignored: 1 });
    const r = await td.admin.query<{ done_at: Date | null }>('SELECT done_at FROM outbox_events WHERE id = $1', [stale]);
    expect(r.rows[0]?.done_at).not.toBeNull();
    const outcome = await td.admin.query<{ outcome: string }>('SELECT outcome FROM outbox_processed WHERE event_id = $1', [stale]);
    expect(outcome.rows).toEqual([{ outcome: 'stale' }]);
    expect(equalOrNewer).not.toBe(stale);
  });

  it('an every consumer still receives an older version after a newer one was handled', async () => {
    const clock = createFixedClock('2030-01-05T00:00:00Z');
    const dispatcher = createDispatcher({ db: td.db, clock });
    const seen: string[] = [];
    let failCreatedOnce = true;
    dispatcher.register({
      name: 'merchant-alert',
      delivery: 'every',
      handle: ({ event }) => {
        if (event.type === 'order.created' && failCreatedOnce) {
          failCreatedOnce = false;
          return Promise.reject(new Error('mail down'));
        }
        seen.push(event.type);
        return Promise.resolve();
      },
    });
    const order = randomUUID();
    const created = await write(order, 1, 'order.created');
    const confirmed = await write(order, 2, 'order.confirmed');
    const first = await dispatcher.runOnce();
    expect(first).toMatchObject({ delivered: 1, failed: 1 });
    expect(seen).toEqual(['order.confirmed']);

    clock.advance(3600_000);
    const second = await dispatcher.runOnce();
    expect(second).toMatchObject({ delivered: 1, ignored: 0 });
    expect(seen).toEqual(['order.confirmed', 'order.created']);
    const outcome = await td.admin.query<{ outcome: string }>('SELECT outcome FROM outbox_processed WHERE event_id = $1', [created]);
    expect(outcome.rows).toEqual([{ outcome: 'handled' }]);
    expect(confirmed).not.toBe(created);
  });

  it('an every consumer processes a redelivered event once', async () => {
    const clock = createFixedClock('2030-01-06T00:00:00Z');
    const dispatcher = createDispatcher({ db: td.db, clock });
    let calls = 0;
    dispatcher.register({
      name: 'merchant-alert-once',
      delivery: 'every',
      handle: () => {
        calls += 1;
        return Promise.resolve();
      },
    });
    const id = await write(randomUUID(), 1, 'order.created');
    await dispatcher.runOnce();
    await td.admin.query('UPDATE outbox_events SET done_at = NULL, next_attempt_at = $2 WHERE id = $1', [id, clock.now()]);
    const second = await dispatcher.runOnce();
    expect(second.delivered).toBe(1);
    expect(calls).toBe(1);
    const marks = await td.admin.query('SELECT 1 FROM outbox_processed WHERE event_id = $1', [id]);
    expect(marks.rowCount).toBe(1);
  });

  it('two dispatchers running at once process an event once', async () => {
    const clock = createFixedClock('2030-01-04T00:00:00Z');
    let calls = 0;
    const make = () => {
      const d = createDispatcher({ db: td.db, clock });
      d.register({
        name: 'slow',
        delivery: 'every',
        handle: async () => {
          calls += 1;
          await new Promise((resolve) => setTimeout(resolve, 150));
        },
      });
      return d;
    };
    const ids = await Promise.all(Array.from({ length: 6 }, () => write(randomUUID(), 1, 'order.created')));
    const [a, b, c] = [make(), make(), make()];
    const summaries = await Promise.all([a.runOnce(), b.runOnce(), c.runOnce()]);
    expect(calls).toBe(ids.length);
    expect(summaries.reduce((n, s) => n + s.delivered, 0)).toBe(ids.length);
  });
});
