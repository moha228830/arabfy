// One source for who holds which scope (spec 8, 15.1): src/kernel/permissions.ts.
// The resolver that builds an Actor, the permission table and the generated
// tests all read it. This test changes that source and asks the resolver: if it
// kept a set of its own, it would not follow.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Scope } from '../../src/kernel/actor.ts';

const OWNER: ReadonlySet<Scope> = new Set<Scope>(['read_products', 'write_staff']);
const ADMIN: ReadonlySet<Scope> = new Set<Scope>(['read_orders']);
const STAFF_ORDERS: ReadonlySet<Scope> = new Set<Scope>(['read_customers']);
const STAFF_THEME: ReadonlySet<Scope> = new Set<Scope>(['read_themes', 'read_studio']);

vi.mock('../../src/kernel/permissions.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/kernel/permissions.ts')>();
  const replaced: Record<string, ReadonlySet<Scope>> = { owner: OWNER, platform_admin: ADMIN, 'staff:orders': STAFF_ORDERS, 'staff:theme': STAFF_THEME };
  return {
    ...original,
    PERMISSION_COLUMNS: original.PERMISSION_COLUMNS.map((column) => ({ ...column, scopes: replaced[column.id] ?? column.scopes })),
  };
});

const { account, admin, createRig, makeStore, ownerActor } = await import('./kit.ts');

let rig: Awaited<ReturnType<typeof createRig>>;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

describe('the actor resolver', () => {
  it("gives the owner the owner column's scopes", async () => {
    const { owner, store } = await makeStore(rig);
    expect((await rig.service.actorIn(owner, store.id))?.scopes).toEqual(OWNER);
  });

  it("gives a platform admin the platform_admin column's scopes", async () => {
    const { store } = await makeStore(rig);
    expect((await rig.service.actorIn(admin(), store.id))?.scopes).toEqual(ADMIN);
  });

  it("gives staff the union of their groups' columns", async () => {
    const { owner, store } = await makeStore(rig);
    const staff = account();
    await rig.service.inviteStaff(ownerActor(owner, store.id), { accountId: staff.id, groups: ['orders', 'theme'] });
    expect((await rig.service.actorIn(staff, store.id))?.scopes).toEqual(new Set([...STAFF_ORDERS, ...STAFF_THEME]));
  });
});
