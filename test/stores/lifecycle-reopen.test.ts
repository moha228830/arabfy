// SEC-15, the reopening: a closed store reopens to the state it was closed
// FROM. Without that rule an owner could launder a platform admin's suspension:
// the admin suspends, the owner closes (allowed, so they can leave and export)
// and reopens, and the store is active again. The use case picks the target and
// the database trigger refuses any other.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import { CLOSED_RETENTION_DAYS } from '../../src/modules/stores/domain/lifecycle.ts';
import { adminActor, admin, createRig, DAY, makeActiveStore, ownerActor, START, type Rig } from './kit.ts';

let rig: Rig;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

async function activeStore() {
  rig.clock.set(START);
  const { owner, store } = await makeActiveStore(rig);
  return { id: store.id, owner: ownerActor(owner, store.id), admin: adminActor(admin(), store.id) };
}

async function statusOf(id: string): Promise<{ status: string; closed_from: string | null }> {
  const r = await rig.td.admin.query<{ status: string; closed_from: string | null }>('SELECT status, closed_from FROM stores WHERE id = $1', [id]);
  const row = r.rows[0];
  if (row === undefined) throw new Error('no such store');
  return row;
}

/** One raw UPDATE as the SECURITY DEFINER function runs it: the caller named, the moment fixed. */
async function rawMove(id: string, to: string, caller: string, when: Date): Promise<string> {
  const client = await rig.td.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.lifecycle_caller', $1, true), set_config('app.store_at', $2, true)`, [caller, when.toISOString()]);
    try {
      await client.query('UPDATE stores SET status = $2 WHERE id = $1', [id, to]);
      return 'moved';
    } catch (error) {
      return error instanceof Error ? error.message : 'error';
    }
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

describe('SEC-15: an owner cannot launder a suspension', () => {
  it('suspend, close, reopen: the store is still suspended, and only the platform admin lifts it', async () => {
    const s = await activeStore();
    await rig.service.suspendStore(s.admin, { reason: 'policy' });
    await rig.service.closeStore(s.owner);
    expect(await statusOf(s.id)).toEqual({ status: 'closed', closed_from: 'suspended' });

    rig.clock.set(new Date(START.getTime() + DAY));
    const reopened = await rig.service.reopenStore(s.owner);
    expect(reopened.status).toBe('suspended');
    expect(await statusOf(s.id)).toEqual({ status: 'suspended', closed_from: null });

    // The owner has no way to lift it.
    const lift = await rig.service.reopenStore(s.owner).catch((e: unknown) => e);
    expect(isAppError(lift) && lift.code).toBe('store.transition_invalid');
    expect((await statusOf(s.id)).status).toBe('suspended');

    await rig.service.unsuspendStore(s.admin);
    expect((await statusOf(s.id)).status).toBe('active');
  });

  it('the database refuses the shortcut even when the use case is bypassed', async () => {
    const s = await activeStore();
    await rig.service.suspendStore(s.admin, { reason: 'policy' });
    await rig.service.closeStore(s.owner);
    const soon = new Date(START.getTime() + DAY);
    expect(await rawMove(s.id, 'active', 'owner', soon)).toMatch(/stores\.reopen/);
    expect(await rawMove(s.id, 'suspended', 'owner', soon)).toBe('moved');
    expect((await statusOf(s.id)).status).toBe('closed');
  });

  it('a store closed from active reopens to active, and may not reopen into a suspension nobody made', async () => {
    const s = await activeStore();
    await rig.service.closeStore(s.owner);
    expect(await statusOf(s.id)).toEqual({ status: 'closed', closed_from: 'active' });
    expect(await rawMove(s.id, 'suspended', 'owner', new Date(START.getTime() + DAY))).toMatch(/stores\.reopen/);
    expect((await rig.service.reopenStore(s.owner)).status).toBe('active');
  });

  it('the owner can still close a suspended store, to leave and export', async () => {
    const s = await activeStore();
    await rig.service.suspendStore(s.admin, { reason: 'policy' });
    expect((await rig.service.closeStore(s.owner)).status).toBe('closed');
  });

  it(`the ${CLOSED_RETENTION_DAYS}-day window holds for a reopening to suspended too`, async () => {
    const s = await activeStore();
    await rig.service.suspendStore(s.admin, { reason: 'policy' });
    await rig.service.closeStore(s.owner);
    const late = new Date(START.getTime() + CLOSED_RETENTION_DAYS * DAY);
    expect(await rawMove(s.id, 'suspended', 'owner', late)).toMatch(/stores\.window/);
    rig.clock.set(late);
    const refused = await rig.service.reopenStore(s.owner).catch((e: unknown) => e);
    expect(isAppError(refused) && refused.code).toBe('store.retention_over');
    expect((await statusOf(s.id)).status).toBe('closed');
  });

  it('a new closing records its own origin, and an unnamed move still needs a caller', async () => {
    const s = await activeStore();
    await rig.service.closeStore(s.owner);
    await rig.service.reopenStore(s.owner);
    await rig.service.suspendStore(s.admin, { reason: 'again' });
    await rig.service.closeStore(s.owner);
    expect((await statusOf(s.id)).closed_from).toBe('suspended');
    await expect(rig.td.db.withStore(s.id, (tx) => sql`SELECT move_store(${s.id}, 'active', 'owner', ${START}::timestamptz)`.execute(tx))).rejects.toThrow(/stores\.reopen/);
  });
});
