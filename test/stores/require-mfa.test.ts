// The owner's requirement of two-step sign-in (spec 18.13, MFA-4) on real Postgres, with identity and stores composed as
// src/main.ts composes them: a member without it is refused with `store.mfa_required` on every route of that store.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, Principal } from '../../src/kernel/actor.ts';
import { totpCode } from '../../src/kernel/totp.ts';
import { createPostgresIdentity } from '../../src/modules/identity/infra/create-identity.ts';
import { createArgon2Hasher } from '../../src/modules/identity/infra/argon2-hasher.ts';
import { createPostgresInvites } from '../../src/modules/stores/infra/postgres-invites.ts';
import { createPostgresStores } from '../../src/modules/stores/infra/postgres-stores.ts';
import { createStaffService, createStoresService, type StaffService, type StoresService } from '../../src/modules/stores/index.ts';
import { createFixture, scopeRouteMethod, scopeRoutePath, type Fixture } from '../support/http-fixture.ts';
import { createFakeMail, freshEmail, freshIp, GOOD_PASSWORD, TEST_KEYRING } from '../identity/kit.ts';
import { createRig, makeStore, ownerActor, type Rig } from './kit.ts';

let rig: Rig;
let identity: ReturnType<typeof createPostgresIdentity>;
let stores: StoresService;
let staff: StaffService;
let fx: Fixture;

beforeAll(async () => {
  rig = await createRig();
  await rig.td.admin.query("UPDATE identity_settings SET value = 'open' WHERE key = 'signup_mode'");
  identity = createPostgresIdentity({ db: rig.td.db, mail: createFakeMail(), clock: rig.clock, secrets: TEST_KEYRING, hasher: createArgon2Hasher({ memoryKiB: 16, passes: 2, parallelism: 1 }) });
  const accountMfa = { enabledAmong: (ids: readonly string[]) => identity.mfaEnabledAmong(ids) };
  stores = createStoresService({ repository: createPostgresStores(rig.td.db, rig.clock), clock: rig.clock, accountEmail: { emailConfirmed: () => Promise.resolve(true) }, accountMfa });
  staff = createStaffService({
    repository: createPostgresInvites(rig.td.db, rig.clock),
    directory: { emailsOf: (ids) => identity.emailsOf(ids) },
    mailer: { send: () => Promise.resolve() },
    links: { accept: (token) => `https://panel.test/#/invite/${token}` },
    accountMfa,
    clock: rig.clock,
  });
  fx = await createFixture({ server: { storeActors: { actorIn: (principal, storeId) => stores.actorIn(principal, storeId) } } });
});

afterAll(async () => {
  await fx.server.close();
  await rig.td.drop();
});

async function person(): Promise<Principal> {
  const result = await identity.register({ email: freshEmail('team'), password: GOOD_PASSWORD, ip: freshIp() });
  return { kind: 'account', id: result.accountId };
}

async function turnOn(who: Principal): Promise<void> {
  const { secret } = await identity.startMfa(who, { password: GOOD_PASSWORD, ip: freshIp() });
  rig.clock.advance(30_000);
  await identity.confirmMfa(who, { code: totpCode(secret, rig.clock.now()), ip: freshIp() });
}

async function ask(who: Principal, storeId: string): Promise<{ status: number; code: string | undefined }> {
  const response = await fx.server.app.inject({ method: scopeRouteMethod('read_orders'), url: scopeRoutePath('read_orders').replace(':storeId', storeId), headers: { authorization: `Bearer ${fx.login(who)}` } });
  return { status: response.statusCode, code: response.json<{ code?: string }>().code };
}

async function shop(): Promise<{ owner: Principal; actor: Actor; storeId: string; member: Principal }> {
  const owner = await person();
  const { store } = await makeStore(rig, owner);
  const actor = ownerActor(owner, store.id);
  const member = await person();
  await stores.inviteStaff(actor, { accountId: member.id, groups: ['orders'] });
  return { owner, actor, storeId: store.id, member };
}

describe('a store that requires two-step sign-in', () => {
  it('is turned on only by an owner who has it, then refuses a member without it on every route of that store and nothing else', async () => {
    const { owner, actor, storeId, member } = await shop();
    await expect(staff.setSecurity(actor, { requireMfa: true })).rejects.toMatchObject({ code: 'store.mfa_enable_first' });
    await turnOn(owner);
    const second = await shop();
    expect((await ask(member, storeId)).status).toBe(200);
    await staff.setSecurity(actor, { requireMfa: true });

    for (const scope of ['read_orders', 'write_orders', 'read_products', 'read_settings', 'read_activity'] as const) {
      const response = await fx.server.app.inject({ method: scopeRouteMethod(scope), url: scopeRoutePath(scope).replace(':storeId', storeId), headers: { authorization: `Bearer ${fx.login(member)}` } });
      expect(response.statusCode, scope).toBe(403);
      expect(response.json<{ code: string }>().code, scope).toBe('store.mfa_required');
    }
    // The other store of another owner asks nothing of anyone.
    await stores.inviteStaff(second.actor, { accountId: member.id, groups: ['orders'] });
    expect((await ask(member, second.storeId)).status).toBe(200);
    // And the list of my stores says which one is locked, without its scopes.
    const mine = await stores.listMyStores(member);
    expect(mine.find((s) => s.id === storeId)).toMatchObject({ scopes: [], mfaRequired: true });
    expect(mine.find((s) => s.id === second.storeId)?.scopes.length).toBeGreaterThan(0);

    await turnOn(member);
    expect((await ask(member, storeId)).status).toBe(200);
  });

  it('shows the owner who has it on, and can be turned back off', async () => {
    const { owner, actor, storeId, member } = await shop();
    await turnOn(owner);
    await staff.setSecurity(actor, { requireMfa: true });
    const team = await staff.team(actor);
    expect(team.requireMfa).toBe(true);
    expect(team.members.find((m) => m.accountId === owner.id)).toMatchObject({ mfa: true });
    expect(team.members.find((m) => m.accountId === member.id)).toMatchObject({ mfa: false });
    await staff.setSecurity(actor, { requireMfa: false });
    expect((await ask(member, storeId)).status).toBe(200);
  });
});
