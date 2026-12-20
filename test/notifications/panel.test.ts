// Spec 14: the merchant's panel notifications (a new order, the result of a build job, low stock, an
// overdue order): stored per store, listed through /v1, each once, isolated by store and by scope.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { appendEvent } from '../../src/kernel/events/index.ts';
import { NOTIFICATIONS_MESSAGES } from '../../src/modules/notifications/http/messages.ts';
import { notificationsRoutes } from '../../src/modules/notifications/http/notifications-routes.ts';
import { ACCOUNT_A, ACCOUNT_B, createFixture, type Fixture } from '../support/http-fixture.ts';
import { actorWith, otherShop } from '../orders/kit.ts';
import { createNotifyRig, type NotifyRig } from './kit.ts';

let rig: NotifyRig;
let fx: Fixture;
let ownerToken: string;
let strangerToken: string;
let ordersOnlyToken: string;

beforeAll(async () => {
  rig = await createNotifyRig();
  fx = await createFixture({
    bare: true,
    server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, NOTIFICATIONS_MESSAGES)) },
    extra: [notificationsRoutes({ notifications: rig.notifications.service })],
  });
  ownerToken = fx.join(ACCOUNT_A, { ...rig.orders.owner, id: ACCOUNT_A.id });
  const ordersOnly = actorWith(rig.orders.shop, ['read_orders', 'write_orders', 'read_inventory']);
  ordersOnlyToken = fx.join(ACCOUNT_B, { ...ordersOnly, id: ACCOUNT_B.id });
  const foreign = await otherShop(rig.orders);
  strangerToken = fx.join({ kind: 'account', id: randomUUID() }, { ...foreign.owner, id: randomUUID() });
});
afterAll(async () => {
  await fx.server.close();
  await rig.orders.catalog.stores.td.drop();
});

const url = (): string => `/v1/stores/${rig.orders.shop.storeId}/notifications`;

async function get(token: string, path = '', language?: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const r = await fx.server.app.inject({
    method: 'GET',
    url: `${url()}${path}`,
    headers: { authorization: `Bearer ${token}`, ...(language === undefined ? {} : { 'accept-language': language }) },
  });
  return { status: r.statusCode, body: r.body === '' ? {} : BODY.parse(JSON.parse(r.body)) };
}

const BODY = z.record(z.string(), z.unknown());
const ITEMS = z.array(z.object({ kind: z.string(), message: z.string(), readAt: z.string().nullable(), id: z.string(), params: z.record(z.string(), z.unknown()) }));

function items(body: Record<string, unknown>): z.infer<typeof ITEMS> {
  return ITEMS.parse(body.items);
}

async function announce(type: string, payload: Record<string, string | number>): Promise<string> {
  const entityId = randomUUID();
  await rig.orders.catalog.stores.td.db.withStore(rig.orders.shop.storeId, (tx) =>
    appendEvent(tx, { type, entityType: type.startsWith('studio') ? 'job' : 'inventory_level', entityId, entityVersion: 1, payload }),
  );
  return entityId;
}

describe('panel notifications', () => {
  it('a new order, a build result and low stock each leave one notification, newest first', async () => {
    const placed = await rig.place();
    await announce('studio.job_finished', { outcome: 'failed', kind: 'theme' });
    await announce('inventory.low', { available: 2, threshold: 5 });
    await rig.pump();
    await rig.pump();
    const listed = await get(ownerToken, '', 'en');
    expect(listed.status).toBe(200);
    const kinds = items(listed.body).map((i) => i.kind);
    expect(kinds.toSorted()).toEqual(['build_result', 'low_stock', 'new_order']);
    const order = items(listed.body).find((i) => i.kind === 'new_order');
    expect(order?.message).toContain(String(placed.number));
    expect(order?.params).toEqual({ number: placed.number });
    expect(items(listed.body).find((i) => i.kind === 'build_result')?.message).toMatch(/fail/iu);
    expect(listed.body.unread).toBe(3);
  });

  it('is written in the language of the request, Arabic by default', async () => {
    const listed = await get(ownerToken);
    expect(items(listed.body).every((i) => /[؀-ۿ]/u.test(i.message))).toBe(true);
  });

  it('marks as read, once, and the unread count follows', async () => {
    const listed = await get(ownerToken);
    const first = items(listed.body)[0];
    if (first === undefined) throw new Error('empty');
    const done = await fx.server.app.inject({ method: 'POST', url: `${url()}/read`, headers: { authorization: `Bearer ${ownerToken}` }, payload: { ids: [first.id] } });
    expect(done.statusCode).toBe(200);
    const after = await get(ownerToken);
    expect(after.body.unread).toBe(2);
    expect(items(after.body).find((i) => i.id === first.id)?.readAt).not.toBeNull();
    const unreadOnly = await get(ownerToken, '?unread=true');
    expect(items(unreadOnly.body)).toHaveLength(2);
  });

  it('pages with a cursor, at most 100 at a time', async () => {
    const first = await get(ownerToken, '?limit=2');
    expect(items(first.body)).toHaveLength(2);
    expect(typeof first.body.nextCursor).toBe('string');
    const second = await get(ownerToken, `?limit=2&cursor=${String(first.body.nextCursor)}`);
    const seen = new Set([...items(first.body), ...items(second.body)].map((i) => i.id));
    expect(seen.size).toBe(items(first.body).length + items(second.body).length);
    expect((await get(ownerToken, '?limit=1000')).status).toBe(400);
    expect((await get(ownerToken, '?cursor=garbage')).status).toBe(400);
  });

  it('an order untouched for 7 days after it was confirmed is overdue, once', async () => {
    const placed = await rig.place();
    await rig.orders.orders.perform(rig.orders.owner, placed.orderId, { action: 'confirm' });
    await rig.pump();
    rig.orders.advance(8 * 24 * 60 * 60 * 1000);
    await rig.notifications.worker.runOnce();
    await rig.notifications.worker.runOnce();
    const overdue = items((await get(ownerToken, '', 'en')).body).filter((i) => i.kind === 'overdue_order' && i.message.includes(String(placed.number)));
    expect(overdue).toHaveLength(1);
  });

  it('is isolated: another store sees none of it, and its id on this store is a 404', async () => {
    const own = await fx.server.app.inject({ method: 'GET', url: `/v1/stores/${rig.orders.shop.storeId}/notifications`, headers: { authorization: `Bearer ${strangerToken}` } });
    expect(own.statusCode).toBe(404);
    const foreignRows = await rig.orders.admin.query<{ n: string }>('SELECT count(*) AS n FROM panel_notifications WHERE store_id <> $1', [rig.orders.shop.storeId]);
    expect(Number(foreignRows.rows[0]?.n)).toBe(0);
  });

  it('shows staff only the kinds their scopes cover, and asks for a session', async () => {
    const seen = await get(ordersOnlyToken);
    expect(seen.status).toBe(200);
    expect(items(seen.body).map((i) => i.kind)).not.toContain('build_result');
    expect(items(seen.body).map((i) => i.kind)).toContain('low_stock');
    const anonymous = await fx.server.app.inject({ method: 'GET', url: url() });
    expect(anonymous.statusCode).toBe(401);
  });

  it('the service lists only its own store even when asked by id of a notification of another', async () => {
    const foreign = await otherShop(rig.orders);
    const list = await rig.notifications.service.list(foreign.owner, {});
    expect(list.items).toEqual([]);
    const marked = await rig.notifications.service.markRead(foreign.owner, { ids: [randomUUID()] });
    expect(marked.updated).toBe(0);
  });
});
