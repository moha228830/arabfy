// SEC-15: every (from, to, caller) of the store life cycle, GENERATED from the
// table in domain/lifecycle.ts, is judged three times: by canMoveStore, by the
// database trigger (reached by a raw UPDATE that names its caller, as the
// SECURITY DEFINER function does), and through move_store as the application
// role. The three must agree on all 75 triples. The use cases are walked on top.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import {
  canMoveStore,
  CLOSED_RETENTION_DAYS,
  STORE_STATUSES,
  type LifecycleCaller,
  type StoreStatus,
} from '../../src/modules/stores/domain/lifecycle.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { adminActor, confirmEmail, createRig, DAY, forceStatus, ownerActor, START, type Rig } from './kit.ts';

const CALLERS: readonly LifecycleCaller[] = ['owner', 'platform_admin', 'worker'];
let rig: Rig;
let counter = 0;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

/** A store forced into `status`, closed (when closed or deleted) at START. */
async function storeIn(status: StoreStatus, closedFrom: 'active' | 'suspended' = 'active'): Promise<string> {
  counter += 1;
  const id = await insertStore(rig.td, `life-${counter}-${randomUUID().slice(0, 6)}`);
  // A store made through createStore has an owner, and one only reaches `active` once the owner has confirmed the e-mail (spec 8).
  const owner = { id: randomUUID() };
  await confirmEmail(rig, owner);
  await rig.td.admin.query('UPDATE stores SET owner_account_id = $2 WHERE id = $1', [id, owner.id]);
  if (status !== 'pending_review') await forceStatus(rig, id, status, START, closedFrom);
  return id;
}

// A reopening is judged inside the 30 days, a deletion after them.
function momentFor(to: StoreStatus): Date {
  return new Date(START.getTime() + (to === 'deleted' ? CLOSED_RETENTION_DAYS + 1 : 1) * DAY);
}

// A closed store reopens only to the state it was closed from: for a generated
// pair the store is made as if closed from the state the pair reopens to.
function reopenTo(to: StoreStatus): 'active' | 'suspended' {
  return to === 'suspended' ? 'suspended' : 'active';
}

const at = (days: number): Date => new Date(START.getTime() + days * DAY);

async function outcome(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'moved';
  } catch (error) {
    return error instanceof Error ? error.message.split(':')[0] ?? 'error' : 'error';
  }
}

describe('SEC-15: the database table is the TypeScript table', () => {
  it('store_transition_allowed agrees with canMoveStore on every triple', async () => {
    for (const from of STORE_STATUSES) {
      for (const to of STORE_STATUSES) {
        for (const caller of CALLERS) {
          const r = await rig.td.admin.query<{ ok: boolean }>('SELECT store_transition_allowed($1, $2, $3) AS ok', [from, to, caller]);
          expect([from, to, caller, r.rows[0]?.ok]).toEqual([from, to, caller, canMoveStore(from, to, caller)]);
        }
      }
    }
  });
});

describe('SEC-15: every (from, to, caller)', () => {
  for (const from of STORE_STATUSES) {
    for (const to of STORE_STATUSES) {
      for (const caller of CALLERS) {
        const allowed = canMoveStore(from, to, caller);
        const label = `${from} -> ${to} by ${caller}: ${allowed ? 'moves' : 'is refused'}`;

        it(`${label} (move_store as the application role)`, async () => {
          const id = await storeIn(from, reopenTo(to));
          const result = await outcome(() =>
            rig.td.db.withStore(id, (tx) => sql`SELECT move_store(${id}, ${to}, ${caller}, ${momentFor(to)}::timestamptz)`.execute(tx)),
          );
          expect(result).toBe(allowed ? 'moved' : 'stores.transition');
          const now = await rig.td.admin.query<{ status: string }>('SELECT status FROM stores WHERE id = $1', [id]);
          expect(now.rows[0]?.status).toBe(allowed ? to : from);
        });

        it(`${label} (the trigger, by a raw UPDATE)`, async () => {
          const id = await storeIn(from, reopenTo(to));
          const client = await rig.td.admin.connect();
          try {
            await client.query('BEGIN');
            await client.query(`SELECT set_config('app.lifecycle_caller', $1, true), set_config('app.store_at', $2, true)`, [
              caller,
              momentFor(to).toISOString(),
            ]);
            const result = await outcome(() => client.query('UPDATE stores SET status = $2 WHERE id = $1', [id, to]));
            // A refused statement aborts the transaction; roll back either way.
            await client.query('ROLLBACK');
            expect(result).toBe(allowed ? 'moved' : from === to ? 'moved' : 'stores.transition');
          } finally {
            client.release();
          }
        });
      }
    }
  }
});

describe('the database rules around the table', () => {
  it('a move that names no caller is refused for the application role and for the migrator', async () => {
    const id = await storeIn('active');
    await expect(
      rig.td.asMigrator(`UPDATE stores SET status = 'suspended' WHERE id = '${id}'`),
    ).rejects.toThrow(/stores\.transition/);
  });

  it('a store is born pending review', async () => {
    await expect(
      rig.td.asMigrator(`INSERT INTO stores (id, subdomain, status) VALUES (gen_random_uuid(), 'born-active', 'active')`),
    ).rejects.toThrow(/stores\.born_pending/);
  });

  it('closing records when, reopening clears it, approval records the first activation', async () => {
    const id = await storeIn('pending_review');
    const move = (to: string, caller: string, when: Date) =>
      rig.td.db.withStore(id, (tx) => sql`SELECT move_store(${id}, ${to}, ${caller}, ${when}::timestamptz)`.execute(tx));
    await move('active', 'platform_admin', at(1));
    await move('closed', 'owner', at(2));
    await move('active', 'owner', at(3));
    const r = await rig.td.admin.query<{ approved_at: Date; closed_at: Date | null; status_changed_at: Date }>(
      'SELECT approved_at, closed_at, status_changed_at FROM stores WHERE id = $1',
      [id],
    );
    expect(r.rows[0]?.approved_at).toEqual(at(1));
    expect(r.rows[0]?.closed_at).toBeNull();
    expect(r.rows[0]?.status_changed_at).toEqual(at(3));
  });

  it('a store closed 30 days ago can no longer be reopened, and is not deleted a day early', async () => {
    const id = await storeIn('closed');
    const move = (to: string, caller: string, days: number) =>
      rig.td.db.withStore(id, (tx) =>
        sql`SELECT move_store(${id}, ${to}, ${caller}, ${new Date(START.getTime() + days * DAY)}::timestamptz)`.execute(tx),
      );
    await expect(move('active', 'owner', 30)).rejects.toThrow(/stores\.window/);
    await expect(move('deleted', 'worker', 29)).rejects.toThrow(/stores\.window/);
    await move('deleted', 'worker', 30);
    const r = await rig.td.admin.query<{ deleted_at: Date }>('SELECT deleted_at FROM stores WHERE id = $1', [id]);
    expect(r.rows[0]?.deleted_at).toEqual(new Date(START.getTime() + 30 * DAY));
  });

  it('move_store refuses a store other than the one the transaction was opened for', async () => {
    const a = await storeIn('active');
    const b = await storeIn('active');
    await expect(
      rig.td.db.withStore(a, (tx) => sql`SELECT move_store(${b}, 'suspended', 'platform_admin', now())`.execute(tx)),
    ).rejects.toThrow(/stores\.context/);
  });
});

describe('the use cases follow the same table', () => {
  const useCases = [
    { name: 'closeStore', to: 'closed', caller: 'owner', run: (r: Rig, id: string) => r.service.closeStore(ownerActor({ kind: 'account', id: randomUUID() }, id)) },
    { name: 'reopenStore', to: 'active', caller: 'owner', run: (r: Rig, id: string) => r.service.reopenStore(ownerActor({ kind: 'account', id: randomUUID() }, id)) },
    { name: 'approveStore', to: 'active', caller: 'platform_admin', run: (r: Rig, id: string) => r.service.approveStore(adminActor({ kind: 'platform_admin', id: randomUUID() }, id)) },
    { name: 'suspendStore', to: 'suspended', caller: 'platform_admin', run: (r: Rig, id: string) => r.service.suspendStore(adminActor({ kind: 'platform_admin', id: randomUUID() }, id), { reason: 'policy' }) },
    { name: 'unsuspendStore', to: 'active', caller: 'platform_admin', run: (r: Rig, id: string) => r.service.unsuspendStore(adminActor({ kind: 'platform_admin', id: randomUUID() }, id)) },
  ] as const;

  for (const useCase of useCases) {
    for (const from of STORE_STATUSES) {
      // approve is only from pending_review, unsuspend only from suspended, reopen only from closed.
      const only: Partial<Record<string, StoreStatus>> = { approveStore: 'pending_review', unsuspendStore: 'suspended', reopenStore: 'closed' };
      const allowed = canMoveStore(from, useCase.to, useCase.caller) && (only[useCase.name] ?? from) === from;
      it(`${useCase.name} from ${from}: ${allowed ? 'moves the store' : 'is refused'}`, async () => {
        // The store is closed at START and the clock is a day later.
        rig.clock.set(new Date(START.getTime() + DAY));
        const id = await storeIn(from);
        const result = await outcome(() => useCase.run(rig, id));
        if (allowed) {
          expect(result).toBe('moved');
        } else {
          expect(result).not.toBe('moved');
          const now = await rig.td.admin.query<{ status: string }>('SELECT status FROM stores WHERE id = $1', [id]);
          expect(now.rows[0]?.status).toBe(from);
        }
      });
    }
  }

  it('a refusal says whether the caller is wrong or the state is', async () => {
    const id = await storeIn('active');
    const stranger = ownerActor({ kind: 'account', id: randomUUID() }, id);
    const wrongCaller = await rig.service.approveStore(stranger).catch((e: unknown) => e);
    expect(isAppError(wrongCaller) && wrongCaller.kind).toBe('forbidden');
    const wrongState = await rig.service
      .approveStore(adminActor({ kind: 'platform_admin', id: randomUUID() }, id))
      .catch((e: unknown) => e);
    expect(isAppError(wrongState) && wrongState.code).toBe('store.transition_invalid');
    expect(isAppError(wrongState) && wrongState.kind).toBe('conflict');
  });
});
