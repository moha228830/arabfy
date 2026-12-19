// PLT-2: a use case called without an actor is refused, and every audit line
// carries the actor's kind and id (spec 15.1).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { auditActorOf, requirePrincipal, requireScope, type Actor } from '../../src/kernel/actor.ts';
import {
  ACCOUNT_A,
  ADMIN,
  STORE_A,
  STORE_B,
  actorOf,
  createFixture,
  type Fixture,
} from '../support/http-fixture.ts';

const OWNER: Actor = actorOf('owner', ACCOUNT_A.id, STORE_A, ['read_products', 'write_products']);

describe('a use case without an actor', () => {
  it('is refused as unauthenticated, never run', () => {
    expect(() => requireScope(undefined, STORE_A, 'read_products')).toThrow(AppError);
    expect(() => requireScope(undefined, STORE_A, 'read_products')).toThrow(expect.objectContaining({ kind: 'unauthenticated' }));
    expect(() => requirePrincipal(undefined)).toThrow(expect.objectContaining({ kind: 'unauthenticated' }));
  });

  it("answers another store's id as absent, and a missing scope as forbidden", () => {
    expect(() => requireScope(OWNER, STORE_B, 'read_products')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => requireScope(OWNER, STORE_A, 'write_orders')).toThrow(expect.objectContaining({ kind: 'forbidden' }));
    expect(requireScope(OWNER, STORE_A, 'write_products')).toBe(OWNER);
  });

  it('records who acted by kind and id', () => {
    expect(auditActorOf(OWNER)).toEqual({ actorKind: 'owner', actorId: ACCOUNT_A.id });
    expect(auditActorOf(ADMIN)).toEqual({ actorKind: 'platform_admin', actorId: ADMIN.id });
  });
});

describe('the audit of a write', () => {
  let fx: Fixture;

  beforeAll(async () => {
    fx = await createFixture({
      extra: [
        (routes) => {
          routes.post('/v1/stores/:storeId/gizmos', { kind: 'store', scope: 'write_products', storeParam: 'storeId' }, () => {
            throw new AppError('conflict', 'gizmo.exists');
          });
          routes.post('/v1/me/password', { kind: 'principal' }, () => ({ ok: true }));
          routes.post('/v1/admin/stores/:storeId/suspend', { kind: 'platform_admin' }, () => ({ ok: true }));
          routes.post('/v1/ping', { kind: 'public' }, () => ({ ok: true }));
        },
      ],
    });
  });

  afterAll(async () => {
    await fx.server.close();
  });

  const post = (url: string, token: string) =>
    fx.server.app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload: {} });

  it('names the actor of a store write, with the route, store, outcome and request id', async () => {
    const token = fx.join(ACCOUNT_A, OWNER);
    const response = await post(`/v1/stores/${STORE_A}/products`, token);
    expect(response.statusCode).toBe(200);
    expect(fx.audit.entries.at(-1)).toEqual({
      actorKind: 'owner',
      actorId: ACCOUNT_A.id,
      storeId: STORE_A,
      action: 'POST /v1/stores/:storeId/products',
      outcome: 'ok',
      status: 200,
      requestId: response.headers['x-request-id'],
    });
  });

  it('records a write that failed, as failed', async () => {
    const token = fx.join(ACCOUNT_A, OWNER);
    const response = await post(`/v1/stores/${STORE_A}/gizmos`, token);
    expect(response.statusCode).toBe(409);
    expect(fx.audit.entries.at(-1)).toMatchObject({ actorKind: 'owner', actorId: ACCOUNT_A.id, outcome: 'failed', status: 409 });
  });

  it('records an account-level write and a platform admin write with their kinds', async () => {
    const account = fx.login(ACCOUNT_A);
    await post('/v1/me/password', account);
    expect(fx.audit.entries.at(-1)).toMatchObject({ actorKind: 'account', actorId: ACCOUNT_A.id, action: 'POST /v1/me/password' });
    const admin = fx.login(ADMIN);
    await post(`/v1/admin/stores/${STORE_A}/suspend`, admin);
    expect(fx.audit.entries.at(-1)).toMatchObject({ actorKind: 'platform_admin', actorId: ADMIN.id });
  });

  it('puts no id, url, query or body in the action: it is the route pattern', async () => {
    const token = fx.join(ACCOUNT_A, OWNER);
    await fx.server.app.inject({ method: 'POST', url: `/v1/stores/${STORE_A}/products?phone=0501234567`, headers: { authorization: `Bearer ${token}` }, payload: { name: 'Mohammed' } });
    const last = JSON.stringify(fx.audit.entries.at(-1));
    expect(last).not.toContain('0501234567');
    expect(last).not.toContain('Mohammed');
  });

  it('does not write a line for a read, or for a public route with nobody to name', async () => {
    const before = fx.audit.entries.length;
    const token = fx.join(ACCOUNT_A, OWNER);
    await fx.server.app.inject({ method: 'GET', url: `/v1/stores/${STORE_A}/products`, headers: { authorization: `Bearer ${token}` } });
    await fx.server.app.inject({ method: 'POST', url: '/v1/ping', payload: {} });
    expect(fx.audit.entries.length).toBe(before);
  });

  it('gives every line an actor kind and an actor id', () => {
    expect(fx.audit.entries.length).toBeGreaterThan(0);
    for (const entry of fx.audit.entries) {
      expect(entry.actorKind).toMatch(/^(owner|staff|ai_job|platform_admin|app|account)$/u);
      expect(entry.actorId.length).toBeGreaterThan(0);
    }
  });

  it('does not turn a finished write into an error when the audit store is down', async () => {
    const broken = await createFixture({
      server: {
        audit: { append: () => Promise.reject(new Error('audit database is down')) },
      },
    });
    const token = broken.join(ACCOUNT_A, OWNER);
    const response = await broken.server.app.inject({
      method: 'POST',
      url: `/v1/stores/${STORE_A}/products`,
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    await broken.server.close();
  });
});
