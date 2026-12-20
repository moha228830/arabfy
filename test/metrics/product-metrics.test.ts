// Spec 18, "product metrics": the numbers of the admin's board, computed from
// funnel_events (ids only). Seeded data with known answers; the funnel consumer
// turns announced events into rows; only a platform admin reads; nothing stored
// or returned holds a name, phone, address or e-mail.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/kernel/actor.ts';
import { createFixedClock } from '../../src/kernel/clock.ts';
import type { DeliveredEvent } from '../../src/kernel/events/index.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import { createProductMetrics, funnelEventsOf, type FunnelEvent, type FunnelKind, type ProductMetrics } from '../../src/modules/metrics/index.ts';
import { createPostgresFunnelRecorder } from '../../src/modules/metrics/infra/postgres-funnel.ts';
import { createPostgresMetricsReader } from '../../src/modules/metrics/infra/postgres-metrics.ts';
import { metricsRoutes } from '../../src/modules/metrics/http/metrics-routes.ts';
import { METRICS_MESSAGES } from '../../src/modules/metrics/http/messages.ts';
import { createHttpServer } from '../../src/kernel/http/server.ts';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { createAdminSessionGuard, type AdminSession } from '../../src/kernel/http/admin-session.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { createHarness, makeAdmin, openSignups, registerAccount, type Harness } from '../identity/kit.ts';

const T0 = new Date('2031-03-01T00:00:00.000Z');
const NOW = new Date('2031-04-15T00:00:00.000Z');
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const at = (base: Date, ms: number): Date => new Date(base.getTime() + ms);

let h: Harness;
let admin: Principal;
const recorder = () => createPostgresFunnelRecorder(h.td.db);

async function put(kind: FunnelKind, when: Date, ids: Partial<Pick<FunnelEvent, 'accountId' | 'storeRef' | 'subjectId' | 'value'>> = {}): Promise<void> {
  await recorder().record({ id: randomUUID(), kind, at: when, ...ids });
}

async function metrics(): Promise<ProductMetrics> {
  const service = createProductMetrics({ reader: createPostgresMetricsReader(h.td.db), clock: createFixedClock(NOW) });
  return service.read(admin);
}

beforeAll(async () => {
  h = await createHarness();
  await openSignups(h);
  admin = await makeAdmin(h, (await registerAccount(h)).accountId);
  const [m1, m2, m3] = [randomUUID(), randomUUID(), randomUUID()];
  const [s1, s2, s3] = [randomUUID(), randomUUID(), randomUUID()];
  // Merchant 1: signs up, store published with a product 30 minutes later, orders at +1 day, comes back after 4 weeks.
  await put('signed_up', T0, { accountId: m1 });
  await put('store_created', at(T0, 5 * MIN), { accountId: m1, storeRef: s1 });
  await put('product_added', at(T0, 20 * MIN), { storeRef: s1, subjectId: randomUUID() });
  await put('store_published', at(T0, 30 * MIN), { storeRef: s1 });
  const o1 = randomUUID();
  const o2 = randomUUID();
  const o3 = randomUUID();
  for (const _ of [o1, o2, o3]) await put('cart_started', at(T0, DAY), { storeRef: s1 });
  await put('cart_started', at(T0, DAY), { storeRef: s1 });
  await put('order_placed', at(T0, DAY), { storeRef: s1, subjectId: o1 });
  await put('order_placed', at(T0, DAY + 5 * MIN), { storeRef: s1, subjectId: o2 });
  await put('order_placed', at(T0, DAY + 10 * MIN), { storeRef: s1, subjectId: o3 });
  await put('order_confirmed', at(T0, DAY + 10 * MIN), { storeRef: s1, subjectId: o1 }); // 10 minutes
  await put('order_confirmed', at(T0, DAY + 35 * MIN), { storeRef: s1, subjectId: o2 }); // 30 minutes
  await put('order_expired', at(T0, DAY + 2 * 60 * MIN), { storeRef: s1, subjectId: o3 });
  await put('merchant_active', at(T0, 29 * DAY), { accountId: m1 });
  // Merchant 2: a store published with a product 2 hours after sign-up, no order in 14 days.
  await put('signed_up', at(T0, 2 * DAY), { accountId: m2 });
  await put('store_created', at(T0, 2 * DAY + MIN), { accountId: m2, storeRef: s2 });
  await put('store_published', at(T0, 2 * DAY + 100 * MIN), { storeRef: s2 });
  await put('product_added', at(T0, 2 * DAY + 120 * MIN), { storeRef: s2, subjectId: randomUUID() });
  await put('merchant_active', at(T0, 3 * DAY), { accountId: m2 });
  // Merchant 3: signed up, a store created, never published. Signed up 10 days before NOW: not yet in the 4-week group.
  await put('signed_up', at(NOW, -10 * DAY), { accountId: m3 });
  await put('store_created', at(NOW, -10 * DAY + MIN), { accountId: m3, storeRef: s3 });
  // Builds and the AI: 3 succeeded, 1 failed; costs on two stores; two edits on one store; one rollback.
  for (let i = 0; i < 3; i += 1) await put('build_succeeded', at(T0, i * MIN), { storeRef: s1, subjectId: randomUUID() });
  await put('build_failed', at(T0, 9 * MIN), { storeRef: s2, subjectId: randomUUID() });
  await put('ai_cost', at(T0, MIN), { storeRef: s1, value: 4_000_000 });
  await put('ai_cost', at(T0, 2 * MIN), { storeRef: s1, value: 2_000_000 });
  await put('ai_cost', at(T0, 3 * MIN), { storeRef: s2, value: 3_000_000 });
  await put('ai_edit', at(T0, 4 * MIN), { storeRef: s1, subjectId: randomUUID() });
  await put('ai_edit', at(T0, 5 * MIN), { storeRef: s1, subjectId: randomUUID() });
  await put('rollback_used', at(T0, 6 * MIN), { storeRef: s2 });
});

afterAll(async () => {
  await h.td.drop();
});

describe('the product metrics, computed on seeded data', () => {
  it('the funnel counts merchants step by step', async () => {
    const m = await metrics();
    expect(m.funnel).toEqual({ signedUp: 3, storeCreated: 3, storePublished: 2, firstProduct: 2, firstOrder: 1 });
    expect(m.storesCreated).toBe(3);
    expect(m.storesPublished).toBe(2);
  });

  it('the time from sign-up to a published store with products is the median of the stores that got there', async () => {
    // Store 1: 30 minutes (published last). Store 2: 120 minutes (product last). Median of {30, 120} = 75.
    expect((await metrics()).minutesToPublishedWithProducts).toBe(75);
  });

  it('the time from publication to the first order', async () => {
    // Store 1 published at +30 min, first order at +1 day: 1410 minutes. Store 2 has none.
    expect((await metrics()).minutesToFirstOrder).toBe(1410);
  });

  it('the share of published stores that got an order within 14 days of publishing', async () => {
    expect((await metrics()).ordersWithin14Days).toEqual({ eligible: 2, received: 1, share: 0.5 });
  });

  it('a store published less than 14 days ago is not counted yet', async () => {
    const early = createProductMetrics({ reader: createPostgresMetricsReader(h.td.db), clock: createFixedClock(at(T0, 3 * DAY)) });
    // At T0+3d only store 1 (published +30min) is old enough? No: 14 days must have passed, so none is.
    expect((await early.read(admin)).ordersWithin14Days).toEqual({ eligible: 0, received: 0, share: null });
  });

  it('the median time to confirm and the share of orders that expired', async () => {
    const m = await metrics();
    expect(m.confirmation.medianMinutes).toBe(20);
    expect(m.confirmation.expiredShare).toBeCloseTo(1 / 3, 10);
  });

  it('orders per store', async () => {
    expect((await metrics()).orders).toEqual({ total: 3, storesWithOrders: 1, perStore: 3 });
  });

  it('from cart to order', async () => {
    expect((await metrics()).cartToOrder).toEqual({ carts: 4, orders: 3, share: 0.75 });
  });

  it('the build success rate and the AI cost per store', async () => {
    const m = await metrics();
    expect(m.builds).toEqual({ succeeded: 3, failed: 1, successShare: 0.75 });
    expect(m.aiCost).toEqual({ totalMicros: 9_000_000, stores: 2, perStoreMicros: 4_500_000 });
  });

  it('the use of AI edits and of rolling back', async () => {
    expect((await metrics()).features).toEqual({ aiEdits: 2, storesWithAiEdits: 1, rollbacks: 1, storesWithRollbacks: 1 });
  });

  it('retention after four weeks counts only accounts old enough, and only a return after the 28th day', async () => {
    // m1 (active at +29d: retained) and m2 (active at +1d after signing up: not retained) are 28+ days old at NOW; m3 is not.
    expect((await metrics()).retention4Weeks).toEqual({ eligible: 2, retained: 1, share: 0.5 });
  });

  it('an empty platform answers zeros and nulls, not errors', async () => {
    const empty = await createHarness();
    try {
      const m = await createProductMetrics({ reader: createPostgresMetricsReader(empty.td.db), clock: createFixedClock(NOW) }).read(admin);
      expect(m.funnel.signedUp).toBe(0);
      expect(m.minutesToPublishedWithProducts).toBeNull();
      expect(m.cartToOrder.share).toBeNull();
      expect(m.builds.successShare).toBeNull();
      expect(m.aiCost.perStoreMicros).toBeNull();
      expect(m.retention4Weeks.share).toBeNull();
    } finally {
      await empty.td.drop();
    }
  });
});

describe('who may read and write', () => {
  it('a merchant account and a missing principal are refused', async () => {
    const service = createProductMetrics({ reader: createPostgresMetricsReader(h.td.db) });
    const merchant = await registerAccount(h);
    await expect(service.read(merchant.principal)).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(service.read(undefined)).rejects.toMatchObject({ kind: 'unauthenticated' });
  });

  it('the admin route answers a platform admin on the admin host and refuses a merchant and a stranger', async () => {
    const service = createProductMetrics({ reader: createPostgresMetricsReader(h.td.db), clock: createFixedClock(NOW) });
    const urls: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };
    const sessions = new Map<string, AdminSession>();
    const guard = createAdminSessionGuard({ sessions: { find: (token) => Promise.resolve(sessions.get(token)) }, hosts: urls, urls });
    const server = createHttpServer({
      authenticator: h.identity.authenticator,
      storeActors: { actorIn: () => Promise.resolve(undefined) },
      audit: createPostgresAudit({ db: h.td.db, clock: h.clock }),
      messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, METRICS_MESSAGES)),
      adminSessions: guard,
    });
    await server.register(metricsRoutes({ metrics: service }));
    await server.ready();
    try {
      sessions.set('admin-token', { principal: admin, csrfToken: 'c' });
      sessions.set('merchant-token', { principal: { kind: 'account', id: randomUUID() }, csrfToken: 'c' });
      const ask = (token?: string, host = 'admin.arabfy.localhost') =>
        server.app.inject({ method: 'GET', url: '/v1/admin/metrics/product', headers: { host, ...(token === undefined ? {} : { cookie: `__Host-session=${token}` }) } });
      const ok = await ask('admin-token');
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ funnel: { signedUp: 3 } });
      expect((await ask('merchant-token')).statusCode).toBe(403);
      expect((await ask()).statusCode).toBe(401);
      expect((await ask('admin-token', 'arabfy.localhost')).statusCode).toBe(404);
    } finally {
      await server.close();
    }
  });

  it('the application role can add events and cannot read, change or delete them', async () => {
    const { sql } = await import('kysely');
    const run = (query: ReturnType<typeof sql>) => h.td.db.withStore('00000000-0000-0000-0000-000000000000', (tx) => query.execute(tx));
    await expect(run(sql`SELECT * FROM funnel_events`)).rejects.toThrow(/permission denied/u);
    await expect(run(sql`UPDATE funnel_events SET value = 1`)).rejects.toThrow(/permission denied/u);
    await expect(run(sql`DELETE FROM funnel_events`)).rejects.toThrow(/permission denied/u);
  });

  it('recording the same event twice adds one row', async () => {
    const event: FunnelEvent = { id: randomUUID(), kind: 'ai_edit', at: T0, storeRef: randomUUID() };
    await recorder().record(event);
    await recorder().record(event);
    const rows = await h.td.admin.query('SELECT 1 FROM funnel_events WHERE id = $1', [event.id]);
    expect(rows.rowCount).toBe(1);
  });

  it('refuses a kind the funnel does not count', async () => {
    await expect(h.td.admin.query("INSERT INTO funnel_events (id, kind, at) VALUES ($1, 'visited_page', now())", [randomUUID()])).rejects.toThrow(/funnel_events_kind_check/u);
  });
});

describe('no personal data', () => {
  it('the table has no column that could hold a name, phone, address or e-mail', async () => {
    const columns = await h.td.admin.query<{ column_name: string; data_type: string }>(
      "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'funnel_events' ORDER BY ordinal_position",
    );
    expect(columns.rows.map((c) => c.column_name)).toEqual(['id', 'kind', 'account_id', 'store_ref', 'subject_id', 'value', 'at']);
    expect(columns.rows.filter((c) => c.data_type === 'text').map((c) => c.column_name)).toEqual(['kind']);
  });

  it('the numbers returned are numbers: no string that could be a person', async () => {
    const text = JSON.stringify(await metrics());
    expect(text).not.toMatch(/@/u);
    const strings = [...text.matchAll(/:"([^"]*)"/gu)].map((m) => m[1] ?? '');
    expect(strings).toEqual([NOW.toISOString()]);
  });
});

const context = (type: string, payload: Record<string, string | number | boolean | null>): DeliveredEvent => ({
  id: randomUUID(),
  storeId: randomUUID(),
  type,
  entityType: 'x',
  entityId: randomUUID(),
  entityVersion: 1,
  payload,
  attempt: 1,
});

const kinds = (type: string, payload: Record<string, string | number | boolean | null> = {}) => funnelEventsOf(context(type, payload), T0).map((e) => e.kind);

describe('the funnel consumer', () => {
  it('maps the events the platform already announces', () => {
    expect(kinds('store.created', { ownerId: randomUUID(), status: 'pending_review' })).toEqual(['store_created']);
    expect(kinds('theme.published')).toEqual(['store_published']);
    expect(kinds('product.changed', { change: 'created' })).toEqual(['product_added']);
    expect(kinds('product.changed', { change: 'updated' })).toEqual([]);
    expect(kinds('order.created', { channel: 'storefront' })).toEqual(['order_placed']);
    expect(kinds('order.confirmed')).toEqual(['order_confirmed']);
    expect(kinds('order.status_changed', { status: 'expired' })).toEqual(['order_expired']);
    expect(kinds('order.status_changed', { status: 'completed' })).toEqual([]);
    expect(kinds('studio.job_finished', { outcome: 'done', kind: 'build' })).toEqual(['build_succeeded']);
    expect(kinds('studio.job_finished', { outcome: 'done', kind: 'edit' })).toEqual(['build_succeeded', 'ai_edit']);
    expect(kinds('studio.job_finished', { outcome: 'failed', kind: 'build' })).toEqual(['build_failed']);
    expect(kinds('studio.job_finished', { outcome: 'cancelled' })).toEqual([]);
    expect(kinds('inventory.low')).toEqual([]);
  });

  it('takes the owner from the event and gives each derived row its own id', () => {
    const owner = randomUUID();
    const [created] = funnelEventsOf(context('store.created', { ownerId: owner }), T0);
    expect(created?.accountId).toBe(owner);
    const rows = funnelEventsOf(context('studio.job_finished', { outcome: 'done', kind: 'edit' }), T0);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
  });
});

describe('the refusal is typed', () => {
  it('uses the module code', async () => {
    const service = createProductMetrics({ reader: createPostgresMetricsReader(h.td.db) });
    try {
      await service.read({ kind: 'account', id: randomUUID() });
    } catch (error) {
      expect(isAppError(error) && error.code).toBe('metrics.admin_only');
    }
  });
});
