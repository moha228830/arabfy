// SEC-11 and SEC-12 (the part about the name): only an active store shows its
// storefront to the public, the others say noindex; a closed store is deleted by
// the worker after 30 days and its name stays reserved. The generated
// pair-by-pair test is lifecycle-states.test.ts.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { STORE_STATUSES } from '../../src/modules/stores/domain/lifecycle.ts';
import { account, adminActor, admin, createRig, DAY, forceStatus, makeActiveStore, makeStore, ownerActor, START, type Rig } from './kit.ts';
import { insertStore } from '../support/tenant-tables.ts';

let rig: Rig;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

describe('SEC-11: who sees a storefront', () => {
  for (const status of STORE_STATUSES) {
    it(`a ${status} store is ${status === 'active' ? 'public' : 'not public, and says noindex'}`, async () => {
      const id = await insertStore(rig.td, `vis-${status.replace('_', '-')}`);
      if (status !== 'pending_review') await forceStatus(rig, id, status, START);
      expect(await rig.service.storefrontVisibility(id)).toEqual({
        status,
        public: status === 'active',
        noindex: status !== 'active',
      });
    });
  }

  it('an unknown store has no visibility at all', async () => {
    expect(await rig.service.storefrontVisibility(randomUUID())).toBeUndefined();
    expect(await rig.service.storefrontVisibility('nope')).toBeUndefined();
  });

  it('a new store is hidden until a platform admin approves it, and hidden again when suspended', async () => {
    const { store } = await makeStore(rig);
    expect((await rig.service.storefrontVisibility(store.id))?.public).toBe(false);
    const actor = adminActor(admin(), store.id);
    await rig.service.approveStore(actor);
    expect((await rig.service.storefrontVisibility(store.id))?.public).toBe(true);
    await rig.service.suspendStore(actor, { reason: 'policy' });
    expect(await rig.service.storefrontVisibility(store.id)).toEqual({ status: 'suspended', public: false, noindex: true });
    await rig.service.unsuspendStore(actor);
    expect((await rig.service.storefrontVisibility(store.id))?.public).toBe(true);
  });

  it('a closed store is not public, and reopening makes it public again', async () => {
    const { owner, store } = await makeActiveStore(rig);
    const actor = ownerActor(owner, store.id);
    await rig.service.closeStore(actor);
    expect((await rig.service.storefrontVisibility(store.id))?.public).toBe(false);
    await rig.service.reopenStore(actor);
    expect((await rig.service.storefrontVisibility(store.id))?.public).toBe(true);
  });
});

describe('the worker deletes what was closed 30 days ago', () => {
  // Stores closed by earlier tests of this file are not this test's business.
  beforeEach(async () => {
    await rig.service.deleteClosedStores(new Date(START.getTime() + 3650 * DAY));
  });

  it('only closed stores past the 30 days, and returns exactly those', async () => {
    rig.clock.set(START);
    const old = await makeActiveStore(rig);
    await rig.service.closeStore(ownerActor(old.owner, old.store.id));
    rig.clock.advance(1 * DAY);
    const recent = await makeActiveStore(rig);
    await rig.service.closeStore(ownerActor(recent.owner, recent.store.id));
    const open = await makeActiveStore(rig);
    const suspended = await makeActiveStore(rig);
    await rig.service.suspendStore(adminActor(admin(), suspended.store.id), { reason: 'x' });

    // Day 30 after the first closing: only the first is due.
    rig.clock.set(new Date(START.getTime() + 30 * DAY));
    expect(await rig.service.deleteClosedStores(rig.clock.now())).toEqual([old.store.id]);
    // Run again: nothing left that is due.
    expect(await rig.service.deleteClosedStores(rig.clock.now())).toEqual([]);
    // A day later the second.
    rig.clock.advance(1 * DAY);
    expect(await rig.service.deleteClosedStores(rig.clock.now())).toEqual([recent.store.id]);

    const statuses = await rig.td.admin.query<{ id: string; status: string }>('SELECT id, status FROM stores WHERE id = ANY($1)', [
      [old.store.id, recent.store.id, open.store.id, suspended.store.id],
    ]);
    expect(Object.fromEntries(statuses.rows.map((r) => [r.id, r.status]))).toEqual({
      [old.store.id]: 'deleted',
      [recent.store.id]: 'deleted',
      [open.store.id]: 'active',
      [suspended.store.id]: 'suspended',
    });
  });

  it('records the deletion in the audit log as the worker', async () => {
    rig.clock.set(START);
    const { owner, store } = await makeActiveStore(rig);
    await rig.service.closeStore(ownerActor(owner, store.id));
    rig.clock.advance(30 * DAY);
    await rig.service.deleteClosedStores(rig.clock.now());
    const rows = await rig.td.admin.query('SELECT action, actor_id, actor_kind, details FROM audit_log WHERE store_id = $1 AND action = $2', [
      store.id,
      'store.deleted',
    ]);
    expect(rows.rows).toEqual([{ action: 'store.deleted', actor_id: null, actor_kind: 'worker', details: { actorKind: 'worker' } }]);
  });

  it('a store reopened in time is not deleted', async () => {
    rig.clock.set(START);
    const { owner, store } = await makeActiveStore(rig);
    const actor = ownerActor(owner, store.id);
    await rig.service.closeStore(actor);
    rig.clock.advance(29 * DAY);
    await rig.service.reopenStore(actor);
    rig.clock.advance(5 * DAY);
    expect(await rig.service.deleteClosedStores(rig.clock.now())).toEqual([]);
  });

  it('too late to reopen: the owner is told so', async () => {
    rig.clock.set(START);
    const { owner, store } = await makeActiveStore(rig);
    const actor = ownerActor(owner, store.id);
    await rig.service.closeStore(actor);
    rig.clock.advance(30 * DAY);
    await expect(rig.service.reopenStore(actor)).rejects.toMatchObject({ kind: 'conflict', code: 'store.retention_over' });
  });

  it('SEC-12 (the name): a deleted store keeps its subdomain reserved', async () => {
    rig.clock.set(START);
    const { owner, store } = await makeActiveStore(rig, account(), { subdomain: 'sec-twelve' });
    await rig.service.closeStore(ownerActor(owner, store.id));
    rig.clock.advance(31 * DAY);
    await rig.service.deleteClosedStores(rig.clock.now());
    await expect(rig.service.createStore(account(), { name: 'Squatter', subdomain: 'sec-twelve', currency: 'SAR' })).rejects.toMatchObject({
      code: 'store.subdomain_held',
    });
  });
});
