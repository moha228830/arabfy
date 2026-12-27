// An invitation's answer carries its link once (spec 3, 18.12): with an Idempotency-Key the answer is not kept, so the
// replay store never holds a link that lets anyone join the store for seven days.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { createPostgresIdempotency } from '../../src/kernel/http/postgres-idempotency.ts';
import { staffRoutes } from '../../src/modules/stores/http/staff-routes.ts';
import { createFixture, type Fixture } from '../support/http-fixture.ts';
import { createStaffRig, shopWithOwner, type StaffRig } from './kit.ts';

let sr: StaffRig;
let fx: Fixture;

beforeAll(async () => {
  sr = await createStaffRig();
  fx = await createFixture({
    bare: true,
    server: {
      idempotency: createPostgresIdempotency({ db: sr.rig.td.db, clock: createFixedClock('2026-12-27T10:00:00Z') }),
      storeActors: { actorIn: (principal, storeId) => sr.rig.service.actorIn(principal, storeId) },
    },
    extra: [staffRoutes({ staff: sr.staff, roles: sr.rig.service })],
  });
});

afterAll(async () => {
  await fx.server.close();
  await sr.rig.td.drop();
});

describe('an invitation sent with an Idempotency-Key', () => {
  it('is not kept for a replay, so its link is never stored', async () => {
    const { owner, storeId } = await shopWithOwner(sr);
    const send = () =>
      fx.server.app.inject({
        method: 'POST',
        url: `/v1/stores/${storeId}/staff/invites`,
        headers: { authorization: `Bearer ${fx.login(owner)}`, 'idempotency-key': 'invite-once-0001', 'content-type': 'application/json' },
        payload: { email: 'new.member@example.com', groups: ['orders'] },
      });
    const first = await send();
    expect(first.statusCode).toBe(201);
    expect(first.headers['cache-control']).toBe('no-store');
    const link = first.json<{ link: string }>().link;
    const token = link.slice(link.lastIndexOf('/') + 1);
    const kept = await sr.rig.td.admin.query<{ body: string }>("SELECT convert_from(body, 'UTF8') AS body FROM idempotency_keys WHERE body IS NOT NULL");
    expect(kept.rows.map((r) => r.body).join('\n')).not.toContain(token);
  });
});
