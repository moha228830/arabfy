// Creating a store appends a `store.created` event through the kernel outbox, in
// the same transaction as the store itself (spec 15, PLT-4): both exist or
// neither does. The payload is the stored schema docs/design/events/store.created.v1.json.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEventSchemas } from '../../src/kernel/events/schemas.ts';
import { account, createRig, makeStore, START, uniqueSubdomain, type Rig } from './kit.ts';

let rig: Rig;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

interface EventRow {
  type: string;
  entity_type: string;
  entity_id: string;
  entity_version: number;
  payload: Record<string, unknown>;
  created_at: Date;
}

async function eventsOf(storeId: string): Promise<EventRow[]> {
  const r = await rig.td.db.withStore(storeId, (tx) =>
    sql<EventRow>`SELECT type, entity_type, entity_id, entity_version, payload, created_at FROM outbox_events`.execute(tx),
  );
  return r.rows;
}

describe('createStore', () => {
  it('appends exactly one store.created event for the store, with its owner and its status', async () => {
    const { owner, store } = await makeStore(rig);
    expect(await eventsOf(store.id)).toEqual([
      {
        type: 'store.created',
        entity_type: 'store',
        entity_id: store.id,
        entity_version: 1,
        payload: { ownerId: owner.id, status: 'pending_review' },
        created_at: START,
      },
    ]);
  });

  it('matches the stored schema of the event', async () => {
    const { store } = await makeStore(rig);
    const schemas = loadEventSchemas(new URL('../../docs/design/events/', import.meta.url).pathname);
    const [event] = await eventsOf(store.id);
    expect(() => schemas.check('store.created', event?.payload)).not.toThrow();
  });

  it('carries no name, no subdomain and no e-mail: ids and a status only', async () => {
    const { store } = await makeStore(rig, account(), { name: 'Private Name Shop' });
    const [event] = await eventsOf(store.id);
    expect(Object.keys(event?.payload ?? {}).toSorted()).toEqual(['ownerId', 'status']);
    expect(JSON.stringify(event)).not.toContain('Private');
  });

  it('writes nothing when the store is refused: a taken subdomain leaves no event behind', async () => {
    const first = await makeStore(rig, account(), { subdomain: uniqueSubdomain('dup') });
    const before = await rig.td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM outbox_events');
    await expect(rig.service.createStore(account(), { name: 'Clash', subdomain: first.store.subdomain, currency: 'SAR' })).rejects.toThrow();
    const after = await rig.td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM outbox_events');
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it('is atomic with the store: an event that cannot be written takes the store with it', async () => {
    const before = await rig.td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM stores');
    // The outbox refuses a type that is not a lowercase dotted word; making it so is a database-level stand-in for a failing append.
    await rig.td.asMigrator(`
      ALTER TABLE outbox_events ADD CONSTRAINT outbox_no_store_created CHECK (type <> 'store.created') NOT VALID;
    `);
    try {
      await expect(rig.service.createStore(account(), { name: 'Atomic', subdomain: uniqueSubdomain('atomic'), currency: 'SAR' })).rejects.toThrow();
      const after = await rig.td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM stores');
      expect(after.rows[0]).toEqual(before.rows[0]);
    } finally {
      await rig.td.asMigrator('ALTER TABLE outbox_events DROP CONSTRAINT outbox_no_store_created');
    }
  });
});
