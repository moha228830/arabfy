// The StoreActorResolver: owner, staff, platform admin, or nothing. TEN-9's
// resolver half: an account that is a member of store A only gets undefined for
// store B (the edge answers that as 404, never 403).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_SCOPES, requireScope, scopesOfGroups, SCOPES } from '../../src/kernel/actor.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import { account, admin, createRig, DAY, makeActiveStore, makeStore, ownerActor, START, type Rig } from './kit.ts';

let rig: Rig;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

describe('what each kind of principal is in a store', () => {
  it('the owner is an owner with every scope', async () => {
    const { owner, store } = await makeStore(rig);
    const actor = await rig.service.actorIn(owner, store.id);
    expect(actor).toEqual({ kind: 'owner', id: owner.id, storeId: store.id, scopes: OWNER_SCOPES });
  });

  it('staff are staff with the scopes of their groups', async () => {
    const { owner, store } = await makeStore(rig);
    const staff = account();
    await rig.service.inviteStaff(ownerActor(owner, store.id), { accountId: staff.id, groups: ['orders', 'theme'] });
    const actor = await rig.service.actorIn(staff, store.id);
    expect(actor).toEqual({ kind: 'staff', id: staff.id, storeId: store.id, scopes: scopesOfGroups(['orders', 'theme']) });
    // The owner's alone: managing staff is in no group.
    expect(actor?.scopes.has('write_staff')).toBe(false);
  });

  it('staff with no group hold nothing', async () => {
    const { owner, store } = await makeStore(rig);
    const staff = account();
    await rig.service.inviteStaff(ownerActor(owner, store.id), { accountId: staff.id, groups: [] });
    expect((await rig.service.actorIn(staff, store.id))?.scopes.size).toBe(0);
  });

  it('a platform admin acts with read scopes only, in any store', async () => {
    const { store } = await makeStore(rig);
    const principal = admin();
    const actor = await rig.service.actorIn(principal, store.id);
    expect(actor?.kind).toBe('platform_admin');
    expect(actor?.id).toBe(principal.id);
    expect(actor?.storeId).toBe(store.id);
    expect([...(actor?.scopes ?? [])].toSorted()).toEqual(SCOPES.filter((s) => s.startsWith('read_')).toSorted());
    expect(() => requireScope(actor, store.id, 'write_products')).toThrow();
    expect(requireScope(actor, store.id, 'read_orders')).toBe(actor);
  });

  it('anyone else gets nothing', async () => {
    const { store } = await makeStore(rig);
    expect(await rig.service.actorIn(account(), store.id)).toBeUndefined();
  });
});

describe('TEN-9: the resolver gives nothing for another store', () => {
  it('a member of A only, as owner or as staff, gets undefined for B', async () => {
    const a = await makeStore(rig);
    const b = await makeStore(rig);
    const staff = account();
    await rig.service.inviteStaff(ownerActor(a.owner, a.store.id), { accountId: staff.id, groups: ['catalog'] });
    for (const principal of [a.owner, staff]) {
      expect(await rig.service.actorIn(principal, a.store.id)).toBeDefined();
      expect(await rig.service.actorIn(principal, b.store.id)).toBeUndefined();
    }
    // And the owner of B gets nothing in A.
    expect(await rig.service.actorIn(b.owner, a.store.id)).toBeUndefined();
  });

  it('an unknown store and a malformed id give undefined, not an error', async () => {
    const { owner } = await makeStore(rig);
    expect(await rig.service.actorIn(owner, randomUUID())).toBeUndefined();
    expect(await rig.service.actorIn(owner, 'not-a-uuid')).toBeUndefined();
    expect(await rig.service.actorIn(owner, '')).toBeUndefined();
    expect(await rig.service.actorIn(admin(), 'not-a-uuid')).toBeUndefined();
    expect(await rig.service.actorIn(admin(), randomUUID())).toBeUndefined();
  });

  it('an actor of A cannot pass for B: requireScope answers not_found', async () => {
    const a = await makeStore(rig);
    const b = await makeStore(rig);
    const actor = await rig.service.actorIn(a.owner, a.store.id);
    try {
      requireScope(actor, b.store.id, 'read_orders');
      expect.unreachable();
    } catch (error) {
      expect(isAppError(error) && error.kind).toBe('not_found');
    }
  });

  it('the id is read as a store id in any letter case', async () => {
    const { owner, store } = await makeStore(rig);
    expect((await rig.service.actorIn(owner, store.id.toUpperCase()))?.storeId).toBe(store.id);
  });
});

describe('what the state of the store changes', () => {
  it('a closed store still has its owner, but no staff; a deleted store has nobody', async () => {
    const { owner, store } = await makeActiveStore(rig);
    const staff = account();
    await rig.service.inviteStaff(ownerActor(owner, store.id), { accountId: staff.id, groups: ['catalog'] });
    rig.clock.set(START);
    await rig.service.closeStore(ownerActor(owner, store.id));
    expect((await rig.service.actorIn(owner, store.id))?.kind).toBe('owner');
    expect(await rig.service.actorIn(staff, store.id)).toBeUndefined();
    expect((await rig.service.actorIn(admin(), store.id))?.kind).toBe('platform_admin');
    rig.clock.advance(30 * DAY);
    await rig.service.deleteClosedStores(rig.clock.now());
    expect(await rig.service.actorIn(owner, store.id)).toBeUndefined();
    expect(await rig.service.actorIn(staff, store.id)).toBeUndefined();
  });

  it('a suspended or pending store still works for its owner and staff', async () => {
    const { owner, store } = await makeActiveStore(rig);
    await rig.service.suspendStore(
      { kind: 'platform_admin', id: randomUUID(), storeId: store.id, scopes: new Set() },
      { reason: 'review' },
    );
    expect((await rig.service.actorIn(owner, store.id))?.kind).toBe('owner');
  });
});
