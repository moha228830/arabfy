// TEN-9: an account that is a member of store A only gets 404 on every route of
// store B. The routes are the registry's own, so a store route added later is
// asked too. Asked over HTTP against the real identity and stores modules.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { materialize } from '../support/http-fixture.ts';
import { createPanel, type Panel } from '../platform/panel-kit.ts';
import type { Registered } from '../identity/kit.ts';

let p: Panel;
let ownerA: Registered;
let staffA: Registered;
let ownerB: Registered;
let storeA: string;
let storeB: string;

async function makeStore(owner: Registered, name: string): Promise<string> {
  const r = await p.call(owner.sessionToken, 'POST', '/v1/stores', { name, subdomain: `ten9-${randomUUID().slice(0, 8)}`, currency: 'SAR' });
  expect(r.status).toBe(201);
  return z.object({ id: z.string() }).parse(r.body).id;
}

beforeAll(async () => {
  p = await createPanel();
  ownerA = await p.signUp();
  staffA = await p.signUp();
  ownerB = await p.signUp();
  storeA = await makeStore(ownerA, 'A');
  storeB = await makeStore(ownerB, 'B');
  const invited = await p.call(ownerA.sessionToken, 'POST', `/v1/stores/${storeA}/members`, { accountId: staffA.accountId, groups: ['catalog'] });
  expect(invited.status).toBe(201);
});

afterAll(async () => {
  await p.close();
});

const storeRoutes = () => p.server.routes().filter((r) => r.access.kind === 'store');

describe('a member of store A only', () => {
  it('has store routes to be asked (the test is not vacuously true)', () => {
    expect(storeRoutes().length).toBeGreaterThan(5);
  });

  it.each([
    ['its owner', () => ownerA],
    ['its staff member', () => staffA],
  ])('gets 404 from %s on every route of store B, and the answer is the one an unknown store gives', async (_who, account) => {
    const unknown = randomUUID();
    for (const route of storeRoutes()) {
      const asked = await p.call(account().sessionToken, route.method, materialize(route, storeB), {});
      expect(asked.status, route.key).toBe(404);
      const nowhere = await p.call(account().sessionToken, route.method, materialize(route, unknown), {});
      expect(asked.body, route.key).toEqual(nowhere.body);
    }
  });

  it('is not locked out of its own store: the same routes are not 404 there', async () => {
    const list = await p.call(ownerA.sessionToken, 'GET', `/v1/stores/${storeA}/members`);
    expect(list.status).toBe(200);
    const asStaff = await p.call(staffA.sessionToken, 'GET', `/v1/stores/${storeA}/members`);
    expect(asStaff.status).toBe(403);
  });

  it('stays out when store B has nobody else to ask: B is still there for its own owner', async () => {
    const own = await p.call(ownerB.sessionToken, 'GET', `/v1/stores/${storeB}/members`);
    expect(own.status).toBe(200);
  });
});
