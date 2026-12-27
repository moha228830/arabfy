// The roles a merchant defines (spec 18.13, ROL-1 to ROL-4), on real Postgres: enforced on routes, never carrying the
// owner's things, joined with the built-in groups, applied from the next request, and not deleted while held.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SCOPES, type Actor, type Principal, type Scope } from '../../src/kernel/actor.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import { accountWithEmail, createStaffRig, shopWithOwner, tokenOf, type StaffRig } from '../staff/kit.ts';
import { account, ensureAccount } from './kit.ts';
import { createFixture, scopeRouteMethod, scopeRoutePath, type Fixture } from '../support/http-fixture.ts';

let sr: StaffRig;
let fx: Fixture;

beforeAll(async () => {
  sr = await createStaffRig();
  fx = await createFixture({ server: { storeActors: { actorIn: (principal, storeId) => sr.rig.service.actorIn(principal, storeId) } } });
});

afterAll(async () => {
  await fx.server.close();
  await sr.rig.td.drop();
});

const code = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
    return 'accepted';
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
};

async function status(principal: Principal, storeId: string, scope: Scope): Promise<number> {
  const response = await fx.server.app.inject({
    method: scopeRouteMethod(scope),
    url: scopeRoutePath(scope).replace(':storeId', storeId),
    headers: { authorization: `Bearer ${fx.login(principal)}` },
  });
  return response.statusCode;
}

async function addMember(actor: Actor, groups: string[], roleIds: string[]): Promise<Principal> {
  const member = account();
  await ensureAccount(sr.rig.td, member);
  await sr.rig.service.inviteStaff(actor, { accountId: member.id, groups, roleIds });
  return member;
}

describe('a custom role', () => {
  it('allows the routes of its scopes, with the read a write implies, and refuses the rest with 403', async () => {
    const { actor, storeId } = await shopWithOwner(sr);
    const role = await sr.rig.service.createRole(actor, { name: 'Stock keeper', scopes: ['write_inventory', 'read_orders'] });
    expect(role.scopes).toEqual(expect.arrayContaining(['read_inventory', 'write_inventory', 'read_orders']));
    const member = await addMember(actor, [], [role.id]);
    for (const scope of ['read_inventory', 'write_inventory', 'read_orders'] as const) expect(await status(member, storeId, scope), scope).toBeLessThan(300);
    for (const scope of ['write_orders', 'read_products', 'write_products', 'read_settings', 'read_activity'] as const) expect(await status(member, storeId, scope), scope).toBe(403);
  });

  it('never holds what is the owner’s: staff and keys, closing the store, the plan, or payment settings', async () => {
    const { actor, storeId } = await shopWithOwner(sr);
    for (const scope of ['read_staff', 'write_staff', 'write_payments', 'nonsense']) {
      expect(await code(sr.rig.service.createRole(actor, { name: `R ${scope}`, scopes: ['read_orders', scope] })), scope).toBe('store.role_scopes_invalid');
    }
    // And the database holds the same line, whatever the code asks of it.
    for (const scope of ['read_staff', 'write_staff', 'write_payments']) {
      await expect(sr.rig.td.admin.query("INSERT INTO store_roles (store_id, id, name, scopes, created_at, updated_at) VALUES ($1, gen_random_uuid(), 'raw', ARRAY[$2]::text[], now(), now())", [storeId, scope])).rejects.toThrow(/violates check constraint/u);
    }
    const all = await sr.rig.service.createRole(actor, { name: 'Everything', scopes: SCOPES.filter((s) => !['read_staff', 'write_staff', 'write_payments'].includes(s)) });
    const member = await addMember(actor, [], [all.id]);
    expect(await status(member, storeId, 'write_settings')).toBeLessThan(300);
    for (const scope of ['write_staff', 'read_staff', 'write_payments'] as const) expect(await status(member, storeId, scope), scope).toBe(403);
    expect(await status(await addMember(actor, ['settings'], []), storeId, 'write_payments')).toBeLessThan(300);
  });

  it('adds up with the built-in groups, changes for every holder on the next request, and leaves old members as they were', async () => {
    const { actor, storeId } = await shopWithOwner(sr);
    const old = await addMember(actor, ['orders'], []);
    const role = await sr.rig.service.createRole(actor, { name: 'Writer', scopes: ['write_content'] });
    const both = await addMember(actor, ['orders'], [role.id]);
    for (const scope of ['write_orders', 'write_content'] as const) expect(await status(both, storeId, scope), scope).toBeLessThan(300);
    expect(await status(old, storeId, 'write_content')).toBe(403);
    expect(await status(old, storeId, 'write_orders')).toBeLessThan(300);

    await sr.rig.service.updateRole(actor, { roleId: role.id, name: 'Writer', scopes: ['read_themes'] });
    expect(await status(both, storeId, 'write_content')).toBe(403);
    expect(await status(both, storeId, 'read_themes')).toBeLessThan(300);
    expect(await status(both, storeId, 'write_orders')).toBeLessThan(300);

    await sr.rig.service.changeGroups(actor, { accountId: both.id, groups: ['orders'], roleIds: [] });
    expect(await status(both, storeId, 'read_themes')).toBe(403);
    expect((await sr.rig.service.listMembers(actor)).find((m) => m.accountId === old.id)).toMatchObject({ groups: ['orders'], roleIds: [] });
  });

  it('is not deleted while a member or an open invitation holds it', async () => {
    const { actor, storeId } = await shopWithOwner(sr);
    const role = await sr.rig.service.createRole(actor, { name: 'Held', scopes: ['read_orders'] });
    const member = await addMember(actor, [], [role.id]);
    expect(await code(sr.rig.service.deleteRole(actor, { roleId: role.id }))).toBe('store.role_in_use');
    await sr.rig.service.removeMember(actor, { accountId: member.id });

    const email = `${storeId.slice(0, 8)}-invited@example.com`;
    const invite = await sr.staff.invite(actor, { email, groups: [], roleIds: [role.id] });
    expect(invite.roleIds).toEqual([role.id]);
    expect(await code(sr.rig.service.deleteRole(actor, { roleId: role.id }))).toBe('store.role_in_use');
    const invited = await accountWithEmail(sr, email);
    const mail = sr.mails.at(-1);
    if (mail === undefined) throw new Error('no mail was sent');
    expect((await sr.staff.preview(invited, { token: tokenOf(mail) })).roleNames).toEqual(['Held']);
    await sr.staff.accept(invited, { token: tokenOf(mail) });
    expect(await status(invited, storeId, 'read_orders')).toBeLessThan(300);
    await sr.rig.service.removeMember(actor, { accountId: invited.id });
    await sr.rig.service.deleteRole(actor, { roleId: role.id });
    expect(await sr.rig.service.listRoles(actor)).toEqual([]);
  });

  it('is at most twenty a store, its name is not repeated, and another store never sees it', async () => {
    const { actor } = await shopWithOwner(sr);
    for (let i = 0; i < 20; i += 1) await sr.rig.service.createRole(actor, { name: `Role ${String(i)}`, scopes: ['read_orders'] });
    expect(await code(sr.rig.service.createRole(actor, { name: 'One more', scopes: ['read_orders'] }))).toBe('store.role_limit');
    expect(await code(sr.rig.service.createRole((await shopWithOwner(sr)).actor, { name: 'role 1', scopes: ['read_orders'] }))).toBe('accepted');
    const first = (await sr.rig.service.listRoles(actor))[0];
    if (first === undefined) throw new Error('no role');
    await sr.rig.service.deleteRole(actor, { roleId: first.id });
    expect(await code(sr.rig.service.createRole(actor, { name: 'ROLE 1', scopes: ['read_orders'] }))).toBe('store.role_name_taken');
    const other = await shopWithOwner(sr);
    expect(await sr.rig.service.listRoles(other.actor)).toEqual([]);
    const second = (await sr.rig.service.listRoles(actor))[0];
    if (second === undefined) throw new Error('no role');
    expect(await code(sr.rig.service.updateRole(other.actor, { roleId: second.id, name: 'x', scopes: ['read_orders'] }))).toBe('store.role_not_found');
    expect(await code(sr.rig.service.deleteRole(other.actor, { roleId: second.id }))).toBe('store.role_not_found');
    expect(await code(addMember(other.actor, [], [second.id]))).toBe('store.role_unknown');
  });
});
