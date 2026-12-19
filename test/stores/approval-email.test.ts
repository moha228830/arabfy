// Spec 8: a store does not become `active` before its owner's e-mail is
// confirmed. The stores module asks a port (filled from identity by main.ts);
// it never reads the accounts table.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import { createStoresService } from '../../src/modules/stores/index.ts';
import { createPostgresStores } from '../../src/modules/stores/infra/postgres-stores.ts';
import { account, adminActor, admin, confirmEmail, createRig, forceStatus, makeStore, uniqueSubdomain, ownerActor, type Rig } from './kit.ts';

let rig: Rig;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

async function failure(run: Promise<unknown>): Promise<{ kind: string; code: string } | undefined> {
  try {
    await run;
    return undefined;
  } catch (error) {
    return isAppError(error) ? { kind: error.kind, code: error.code } : undefined;
  }
}

async function statusOf(id: string): Promise<string | undefined> {
  const r = await rig.td.admin.query<{ status: string }>('SELECT status FROM stores WHERE id = $1', [id]);
  return r.rows[0]?.status;
}

describe('approving a store', () => {
  it('is refused while the owner has not confirmed the e-mail, and nothing changes', async () => {
    const { store } = await makeStore(rig, account(), { confirmed: false });
    const refused = await failure(rig.service.approveStore(adminActor(admin(), store.id)));
    expect(refused).toEqual({ kind: 'conflict', code: 'store.owner_email_unconfirmed' });
    expect(await statusOf(store.id)).toBe('pending_review');
    const lines = await rig.td.admin.query("SELECT 1 FROM audit_log WHERE store_id = $1 AND action = 'store.approved'", [store.id]);
    expect(lines.rows).toHaveLength(0);
  });

  it('goes through once the owner confirms', async () => {
    const { owner, store } = await makeStore(rig, account(), { confirmed: false });
    await confirmEmail(rig, owner);
    expect((await rig.service.approveStore(adminActor(admin(), store.id))).status).toBe('active');
  });

  it('asks about the OWNER of the store, not the admin', async () => {
    const { owner, store } = await makeStore(rig, account(), { confirmed: true });
    rig.emailAsked.length = 0;
    await rig.service.approveStore(adminActor(admin(), store.id));
    expect(rig.emailAsked).toEqual([owner.id]);
  });

  it('is refused for a store with no owner on record: nobody can have confirmed', async () => {
    const id = randomUUID();
    await rig.td.admin.query('INSERT INTO stores (id, subdomain) VALUES ($1, $2)', [id, uniqueSubdomain('bare')]);
    expect(await failure(rig.service.approveStore(adminActor(admin(), id)))).toEqual({ kind: 'conflict', code: 'store.owner_email_unconfirmed' });
    expect(await statusOf(id)).toBe('pending_review');
  });

  it('still says the state is wrong, not the mailbox, for a store that is not waiting for review', async () => {
    const { store } = await makeStore(rig, account(), { confirmed: false });
    await forceStatus(rig, store.id, 'active');
    expect(await failure(rig.service.approveStore(adminActor(admin(), store.id)))).toEqual({ kind: 'conflict', code: 'store.transition_invalid' });
  });

  it('does not ask the owner of a store that cannot be approved anyway', async () => {
    const { store } = await makeStore(rig, account(), { confirmed: true });
    await forceStatus(rig, store.id, 'closed');
    rig.emailAsked.length = 0;
    await failure(rig.service.approveStore(adminActor(admin(), store.id)));
    expect(rig.emailAsked).toEqual([]);
  });

  it('is not approved when the port itself fails: the store stays pending and the error is not swallowed', async () => {
    const { store } = await makeStore(rig, account(), { confirmed: true });
    const down = createStoresService({
      repository: createPostgresStores(rig.td.db),
      clock: rig.clock,
      accountEmail: { emailConfirmed: () => Promise.reject(new Error('identity is down')) },
    });
    await expect(down.approveStore(adminActor(admin(), store.id))).rejects.toThrow('identity is down');
    expect(await statusOf(store.id)).toBe('pending_review');
  });

  it('an owner approving their own store is still forbidden, confirmed or not', async () => {
    const { owner, store } = await makeStore(rig, account(), { confirmed: true });
    expect((await failure(rig.service.approveStore(ownerActor(owner, store.id))))?.kind).toBe('forbidden');
  });
});
