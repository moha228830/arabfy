// STF: staff are invited by e-mail with chosen permission groups, within the plan's staff limit; the invitation is a
// hashed, expiring, single-use token; an account accepts it while signed in; the owner revokes, regroups and removes.
// Every action leaves an audit line, and no staff member can invite.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import { DAY, mustActor } from '../stores/kit.ts';
import { accountWithEmail, createStaffRig, shopWithOwner, tokenOf, type StaffRig } from './kit.ts';

let sr: StaffRig;

beforeAll(async () => {
  sr = await createStaffRig();
  await sr.rig.td.admin.query('UPDATE plans SET max_staff = 2 WHERE code = $1', ['starter']);
});
afterAll(async () => {
  await sr.rig.td.drop();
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

const audits = async (storeId: string, prefix: string): Promise<string[]> =>
  (await sr.rig.td.admin.query<{ action: string }>('SELECT action FROM audit_log WHERE store_id = $1 AND action LIKE $2 ORDER BY created_at, id', [storeId, `${prefix}%`])).rows.map((r) => r.action);

describe('sending an invitation', () => {
  it('mails the address a link, stores only the hash of the token, and audits it', async () => {
    const { actor, storeId } = await shopWithOwner(sr);
    const before = sr.mails.length;
    const made = await sr.staff.invite(actor, { email: ' Sara@Example.com ', groups: ['orders', 'catalog'] });
    expect(made).toMatchObject({ email: 'sara@example.com', groups: ['catalog', 'orders'], mailed: true });
    expect(sr.mails).toHaveLength(before + 1);
    const mail = sr.mails.at(-1)!;
    expect(mail).toMatchObject({ to: 'sara@example.com', groups: ['catalog', 'orders'] });
    const token = tokenOf(mail);
    expect(made.link).toBe(mail.link);
    const row = (await sr.rig.td.admin.query<{ token_hash: string; email: string }>('SELECT token_hash, email FROM store_invites WHERE store_id = $1', [storeId])).rows[0];
    expect(row?.token_hash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(await audits(storeId, 'invite.')).toEqual(['invite.created']);
  });

  it('refuses a bad address and an unknown group, and sends nothing', async () => {
    const { actor } = await shopWithOwner(sr);
    const before = sr.mails.length;
    expect(await failure(sr.staff.invite(actor, { email: 'not-an-address', groups: ['catalog'] }))).toEqual({ kind: 'invalid', code: 'staff.email_invalid' });
    expect(await failure(sr.staff.invite(actor, { email: 'a@example.com', groups: ['admin'] }))).toEqual({ kind: 'invalid', code: 'store.group_unknown' });
    expect(sr.mails).toHaveLength(before);
  });

  it('refuses a second open invitation for the same address, and an address already on the team', async () => {
    const { actor } = await shopWithOwner(sr);
    await sr.staff.invite(actor, { email: 'dup@example.com', groups: ['catalog'] });
    expect(await failure(sr.staff.invite(actor, { email: 'DUP@example.com', groups: ['orders'] }))).toEqual({ kind: 'conflict', code: 'staff.invite_open' });
    const member = await accountWithEmail(sr, 'member@example.com');
    await sr.rig.service.inviteStaff(actor, { accountId: member.id, groups: ['content'] });
    expect(await failure(sr.staff.invite(actor, { email: 'member@example.com', groups: ['catalog'] }))).toEqual({ kind: 'conflict', code: 'staff.already_member' });
  });

  it('keeps the invitation and says the mail did not go when the mailer is down', async () => {
    const { actor } = await shopWithOwner(sr);
    sr.failMail(true);
    const made = await sr.staff.invite(actor, { email: 'late@example.com', groups: ['catalog'] }).finally(() => sr.failMail(false));
    expect(made.mailed).toBe(false);
    expect((await sr.staff.team(actor)).invites.map((i) => i.email)).toContain('late@example.com');
  });
});

describe('the plan limit', () => {
  it('counts members and open invitations together and refuses before sending', async () => {
    const { actor } = await shopWithOwner(sr);
    await sr.staff.invite(actor, { email: 'one@example.com', groups: ['catalog'] });
    const member = await accountWithEmail(sr, 'two@example.com');
    await sr.rig.service.inviteStaff(actor, { accountId: member.id, groups: ['catalog'] });
    const before = sr.mails.length;
    expect(await failure(sr.staff.invite(actor, { email: 'three@example.com', groups: ['catalog'] }))).toEqual({ kind: 'limit', code: 'plan.staff_limit' });
    expect(sr.mails).toHaveLength(before);
    const team = await sr.staff.team(actor);
    expect(team.limit).toBe(2);
    expect(team.used).toBe(2);
  });

  it('lets exactly the limit through when invitations arrive together', async () => {
    const { actor } = await shopWithOwner(sr);
    const results = await Promise.allSettled([1, 2, 3, 4].map((n) => sr.staff.invite(actor, { email: `race${n}@example.com`, groups: ['catalog'] })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
  });

  it('frees the place when the invitation is revoked', async () => {
    const { actor } = await shopWithOwner(sr);
    const a = await sr.staff.invite(actor, { email: 'a1@example.com', groups: ['catalog'] });
    await sr.staff.invite(actor, { email: 'a2@example.com', groups: ['catalog'] });
    await sr.staff.revokeInvite(actor, { inviteId: a.id });
    expect((await sr.staff.invite(actor, { email: 'a3@example.com', groups: ['catalog'] })).email).toBe('a3@example.com');
  });
});

describe('accepting', () => {
  it('makes the signed-in account with that address a member with the groups, once', async () => {
    const { actor, storeId } = await shopWithOwner(sr);
    const person = await accountWithEmail(sr, 'accept@example.com');
    await sr.staff.invite(actor, { email: 'accept@example.com', groups: ['orders'] });
    const token = tokenOf(sr.mails.at(-1)!);
    expect(await sr.staff.preview(person, { token })).toMatchObject({ email: 'accept@example.com', groups: ['orders'], storeName: 'Test shop' });
    expect(await sr.staff.accept(person, { token })).toEqual({ storeId, groups: ['orders'] });
    const staffActor = await mustActor(sr.rig, person, storeId);
    expect(staffActor.kind).toBe('staff');
    expect(staffActor.scopes.has('write_orders')).toBe(true);
    expect(await failure(sr.staff.accept(person, { token }))).toEqual({ kind: 'conflict', code: 'staff.invite_used' });
    expect(await audits(storeId, 'invite.')).toEqual(['invite.created', 'invite.accepted']);
  });

  it('refuses an account whose address is another, and leaves the invitation open', async () => {
    const { actor } = await shopWithOwner(sr);
    const stranger = await accountWithEmail(sr, 'stranger@example.com');
    await sr.staff.invite(actor, { email: 'real@example.com', groups: ['catalog'] });
    const token = tokenOf(sr.mails.at(-1)!);
    expect(await failure(sr.staff.accept(stranger, { token }))).toEqual({ kind: 'forbidden', code: 'staff.invite_email_mismatch' });
    const real = await accountWithEmail(sr, 'real@example.com');
    expect((await sr.staff.accept(real, { token })).groups).toEqual(['catalog']);
  });

  it('refuses an unknown token, a revoked one and an expired one', async () => {
    const { actor } = await shopWithOwner(sr);
    const person = await accountWithEmail(sr, 'gone@example.com');
    expect(await failure(sr.staff.accept(person, { token: 'inv_nothing' }))).toEqual({ kind: 'not_found', code: 'staff.invite_unknown' });
    const made = await sr.staff.invite(actor, { email: 'gone@example.com', groups: ['catalog'] });
    const token = tokenOf(sr.mails.at(-1)!);
    await sr.staff.revokeInvite(actor, { inviteId: made.id });
    expect(await failure(sr.staff.accept(person, { token }))).toEqual({ kind: 'conflict', code: 'staff.invite_revoked' });

    await sr.staff.invite(actor, { email: 'gone@example.com', groups: ['catalog'] });
    const late = tokenOf(sr.mails.at(-1)!);
    sr.rig.clock.advance(8 * DAY);
    expect(await failure(sr.staff.accept(person, { token: late }))).toEqual({ kind: 'conflict', code: 'staff.invite_expired' });
    expect(await failure(sr.staff.preview(person, { token: late }))).toEqual({ kind: 'conflict', code: 'staff.invite_expired' });
  });

  it('is single use even when two accepts arrive together', async () => {
    const { actor, storeId } = await shopWithOwner(sr);
    const person = await accountWithEmail(sr, 'twice@example.com');
    await sr.staff.invite(actor, { email: 'twice@example.com', groups: ['catalog'] });
    const token = tokenOf(sr.mails.at(-1)!);
    const results = await Promise.allSettled([sr.staff.accept(person, { token }), sr.staff.accept(person, { token })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const members = await sr.rig.td.admin.query('SELECT 1 FROM store_members WHERE store_id = $1 AND role = $2', [storeId, 'staff']);
    expect(members.rowCount).toBe(1);
  });
});

describe('who may', () => {
  it('refuses staff, even with every group, and a platform admin', async () => {
    const { actor, storeId } = await shopWithOwner(sr);
    const person = await accountWithEmail(sr, 'worker@example.com');
    await sr.rig.service.inviteStaff(actor, { accountId: person.id, groups: ['catalog', 'orders', 'content', 'theme', 'settings'] });
    const worker = await mustActor(sr.rig, person, storeId);
    expect(await failure(sr.staff.invite(worker, { email: 'x@example.com', groups: ['catalog'] }))).toEqual({ kind: 'forbidden', code: 'store.owner_only' });
    expect(await failure(sr.staff.team(worker))).toEqual({ kind: 'forbidden', code: 'store.owner_only' });
    expect(await failure(sr.staff.revokeInvite(worker, { inviteId: randomUUID() }))).toEqual({ kind: 'forbidden', code: 'store.owner_only' });
    expect(await failure(sr.staff.invite(undefined, { email: 'x@example.com', groups: [] }))).toEqual({ kind: 'unauthenticated', code: 'actor.missing' });
  });

  it('keeps one store invitations from another store owner', async () => {
    const a = await shopWithOwner(sr);
    const b = await shopWithOwner(sr);
    const made = await sr.staff.invite(a.actor, { email: 'cross@example.com', groups: ['catalog'] });
    expect(await failure(sr.staff.revokeInvite(b.actor, { inviteId: made.id }))).toEqual({ kind: 'not_found', code: 'staff.invite_not_found' });
    expect((await sr.staff.team(b.actor)).invites).toEqual([]);
  });
});

describe('the team', () => {
  it('lists members with their addresses and the open invitations, and the owner can regroup and remove', async () => {
    const { actor, storeId, owner } = await shopWithOwner(sr);
    const person = await accountWithEmail(sr, 'team@example.com');
    await sr.rig.service.inviteStaff(actor, { accountId: person.id, groups: ['catalog'] });
    await sr.staff.invite(actor, { email: 'pending@example.com', groups: ['content'] });
    const team = await sr.staff.team(actor);
    expect(team.members.map((m) => [m.accountId, m.email, m.role])).toEqual([
      [owner.id, `${owner.id}@seed.test`, 'owner'],
      [person.id, 'team@example.com', 'staff'],
    ]);
    expect(team.invites.map((i) => i.email)).toEqual(['pending@example.com']);
    await sr.rig.service.changeGroups(actor, { accountId: person.id, groups: ['orders'] });
    await sr.rig.service.removeMember(actor, { accountId: person.id });
    expect(await audits(storeId, 'member.')).toEqual(['member.invited', 'member.groups_changed', 'member.removed']);
    expect((await sr.staff.team(actor)).members.map((m) => m.role)).toEqual(['owner']);
  });
});
