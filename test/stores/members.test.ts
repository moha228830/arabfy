// Members: the owner invites staff with permission groups, changes them and
// removes them; the owner is never removed and never demoted; one owner per store.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import { account, adminActor, admin, createRig, ensureAccount, makeStore, mustActor, ownerActor, type Rig } from './kit.ts';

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
    if (!isAppError(error)) throw error;
    return { kind: error.kind, code: error.code };
  }
}

describe('the owner', () => {
  it('is a member from the first moment, with no groups', async () => {
    const { owner, store } = await makeStore(rig);
    const members = await rig.service.listMembers(ownerActor(owner, store.id));
    expect(members).toEqual([{ accountId: owner.id, role: 'owner', groups: [], roleIds: [], createdAt: expect.any(Date) }]);
  });

  it('cannot be removed, by the owner or by anyone', async () => {
    const { owner, store } = await makeStore(rig);
    const actor = ownerActor(owner, store.id);
    expect(await failure(rig.service.removeMember(actor, { accountId: owner.id }))).toEqual({ kind: 'conflict', code: 'store.owner_protected' });
    expect((await rig.service.listMembers(actor)).map((m) => m.role)).toEqual(['owner']);
  });

  it('cannot be demoted or given groups', async () => {
    const { owner, store } = await makeStore(rig);
    const actor = ownerActor(owner, store.id);
    expect(await failure(rig.service.changeGroups(actor, { accountId: owner.id, groups: ['catalog'] }))).toEqual({
      kind: 'conflict',
      code: 'store.owner_protected',
    });
  });

  it('is protected by the database too: no SQL removes or demotes the owner, and no second owner can be added', async () => {
    const { owner, store } = await makeStore(rig);
    const run = (query: ReturnType<typeof sql>) => rig.td.db.withStore(store.id, (tx) => query.execute(tx));
    await expect(run(sql`DELETE FROM store_members WHERE store_id = ${store.id} AND account_id = ${owner.id}`)).rejects.toThrow(/owner_protected/);
    await expect(run(sql`UPDATE store_members SET role = 'staff' WHERE store_id = ${store.id} AND account_id = ${owner.id}`)).rejects.toThrow(/immutable/);
    await expect(
      run(sql`INSERT INTO store_members (store_id, account_id, role, created_at) VALUES (${store.id}, ${randomUUID()}, 'owner', now())`),
    ).rejects.toThrow(/store_members_one_owner_key/);
    const staff = randomUUID();
    await ensureAccount(rig.td, staff);
    await run(sql`INSERT INTO store_members (store_id, account_id, role, created_at) VALUES (${store.id}, ${staff}, 'staff', now())`);
    await expect(run(sql`UPDATE store_members SET role = 'owner' WHERE store_id = ${store.id} AND account_id = ${staff}`)).rejects.toThrow(/immutable/);
  });
});

describe('staff', () => {
  it('cannot be an account that does not exist: refused as not found, and nothing is added', async () => {
    const { owner, store } = await makeStore(rig);
    const ghost = randomUUID();
    expect(await failure(rig.strict.inviteStaff(ownerActor(owner, store.id), { accountId: ghost, groups: ['catalog'] }))).toEqual({
      kind: 'not_found',
      code: 'store.account_not_found',
    });
    expect((await rig.strict.listMembers(ownerActor(owner, store.id))).map((m) => m.accountId)).toEqual([owner.id]);
  });

  it('are invited by the owner with their groups, and their scopes follow the groups', async () => {
    const { owner, store } = await makeStore(rig);
    const staff = account();
    const member = await rig.service.inviteStaff(ownerActor(owner, store.id), { accountId: staff.id, groups: ['orders', 'catalog'] });
    expect(member).toMatchObject({ accountId: staff.id, role: 'staff', groups: ['catalog', 'orders'] });
    const actor = await mustActor(rig, staff, store.id);
    expect(actor.kind).toBe('staff');
    expect(actor.scopes.has('write_orders')).toBe(true);
    expect(actor.scopes.has('write_themes')).toBe(false);
  });

  it('groups are stored once each and in the order of the groups table', async () => {
    const { owner, store } = await makeStore(rig);
    const member = await rig.service.inviteStaff(ownerActor(owner, store.id), {
      accountId: randomUUID(),
      groups: ['settings', 'catalog', 'settings'],
    });
    expect(member.groups).toEqual(['catalog', 'settings']);
  });

  it('cannot be invited twice, and an unknown group is refused', async () => {
    const { owner, store } = await makeStore(rig);
    const actor = ownerActor(owner, store.id);
    const staff = randomUUID();
    await rig.service.inviteStaff(actor, { accountId: staff, groups: ['content'] });
    expect(await failure(rig.service.inviteStaff(actor, { accountId: staff, groups: ['content'] }))).toEqual({ kind: 'conflict', code: 'store.member_exists' });
    expect(await failure(rig.service.inviteStaff(actor, { accountId: randomUUID(), groups: ['staff'] }))).toEqual({ kind: 'invalid', code: 'store.group_unknown' });
    expect(await failure(rig.service.inviteStaff(actor, { accountId: 'not-a-uuid', groups: ['content'] }))).toEqual({ kind: 'invalid', code: 'store.account_invalid' });
    expect(await failure(rig.service.inviteStaff(actor, { accountId: owner.id, groups: ['content'] }))).toEqual({ kind: 'conflict', code: 'store.member_exists' });
  });

  it('change groups, and the next resolution shows it', async () => {
    const { owner, store } = await makeStore(rig);
    const actor = ownerActor(owner, store.id);
    const staff = account();
    await rig.service.inviteStaff(actor, { accountId: staff.id, groups: ['catalog'] });
    const changed = await rig.service.changeGroups(actor, { accountId: staff.id, groups: ['theme'] });
    expect(changed.groups).toEqual(['theme']);
    const resolved = await mustActor(rig, staff, store.id);
    expect(resolved.scopes.has('write_themes')).toBe(true);
    expect(resolved.scopes.has('write_products')).toBe(false);
    expect(await failure(rig.service.changeGroups(actor, { accountId: randomUUID(), groups: ['theme'] }))).toEqual({ kind: 'not_found', code: 'store.member_not_found' });
  });

  it('are removed, and lose their access at once', async () => {
    const { owner, store } = await makeStore(rig);
    const actor = ownerActor(owner, store.id);
    const staff = account();
    await rig.service.inviteStaff(actor, { accountId: staff.id, groups: ['orders'] });
    await rig.service.removeMember(actor, { accountId: staff.id });
    expect(await rig.service.actorIn(staff, store.id)).toBeUndefined();
    expect(await failure(rig.service.removeMember(actor, { accountId: staff.id }))).toEqual({ kind: 'not_found', code: 'store.member_not_found' });
  });
});

describe('who may manage members: the owner alone', () => {
  it('staff, even with every group, are refused', async () => {
    const { owner, store } = await makeStore(rig);
    const staff = account();
    await rig.service.inviteStaff(ownerActor(owner, store.id), {
      accountId: staff.id,
      groups: ['catalog', 'orders', 'content', 'theme', 'settings'],
    });
    const actor = await mustActor(rig, staff, store.id);
    const other = randomUUID();
    expect((await failure(rig.service.inviteStaff(actor, { accountId: other, groups: ['catalog'] })))?.kind).toBe('forbidden');
    expect((await failure(rig.service.changeGroups(actor, { accountId: staff.id, groups: ['catalog'] })))?.kind).toBe('forbidden');
    expect((await failure(rig.service.removeMember(actor, { accountId: owner.id })))?.kind).toBe('forbidden');
    expect((await failure(rig.service.listMembers(actor)))?.kind).toBe('forbidden');
  });

  it('a platform admin is refused', async () => {
    const a = await makeStore(rig);
    const adminOn = adminActor(admin(), a.store.id);
    expect((await failure(rig.service.inviteStaff(adminOn, { accountId: randomUUID(), groups: [] })))?.kind).toBe('forbidden');
    expect((await failure(rig.service.listMembers(adminOn)))?.kind).toBe('forbidden');
  });

  it('a missing actor is unauthenticated', async () => {
    // @ts-expect-error the edge never passes undefined, but a use case must refuse it
    expect((await failure(rig.service.inviteStaff(undefined, { accountId: randomUUID(), groups: [] })))?.kind).toBe('unauthenticated');
  });
});

describe('the table of members', () => {
  it('refuses a group the groups table does not have, a repeated group, and an owner with groups', async () => {
    const { store } = await makeStore(rig);
    const insert = async (groups: string, role = 'staff') => {
      const member = randomUUID();
      await ensureAccount(rig.td, member);
      return rig.td.db.withStore(store.id, (tx) =>
        sql`INSERT INTO store_members (store_id, account_id, role, staff_groups, created_at)
            VALUES (${store.id}, ${member}, ${role}, ${sql.raw(groups)}, now())`.execute(tx),
      );
    };
    await expect(insert(`ARRAY['staff']::text[]`)).rejects.toThrow(/store_members_groups_check/);
    await expect(insert(`ARRAY['catalog','catalog']::text[]`)).rejects.toThrow(/store_members_groups_check/);
    await expect(insert(`ARRAY['catalog',NULL]::text[]`)).rejects.toThrow(/store_members_groups_check/);
    await expect(insert(`ARRAY['catalog']::text[]`, 'owner')).rejects.toThrow(/owner/);
    await expect(insert(`ARRAY['catalog','orders']::text[]`)).resolves.toBeDefined();
  });

  it('is isolated by store, and the platform role reads across stores but cannot write', async () => {
    const a = await makeStore(rig);
    const b = await makeStore(rig);
    const inA = await rig.td.db.withStore(a.store.id, (tx) => sql<{ account_id: string }>`SELECT account_id FROM store_members`.execute(tx));
    expect(inA.rows.map((r) => r.account_id)).toEqual([a.owner.id]);
    await expect(
      rig.td.db.withStore(a.store.id, (tx) =>
        sql`INSERT INTO store_members (store_id, account_id, role, created_at) VALUES (${b.store.id}, ${randomUUID()}, 'staff', now())`.execute(tx),
      ),
    ).rejects.toThrow(/row-level security/);
    const across = await rig.td.db.withPlatform((tx) =>
      sql<{ store_id: string }>`SELECT store_id FROM store_members WHERE account_id IN (${a.owner.id}, ${b.owner.id})`.execute(tx),
    );
    expect(across.rows.map((r) => r.store_id).toSorted()).toEqual([a.store.id, b.store.id].toSorted());
    await expect(
      rig.td.db.withPlatform((tx) => sql`DELETE FROM store_members`.execute(tx)),
    ).rejects.toThrow();
  });
});
