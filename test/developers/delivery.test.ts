// WHK-3 to WHK-10 (spec 18.12): what is sent, how it is signed, where it may go, and what happens when it fails. The
// receiver is a real HTTP server on a local socket, reached through the real fetch guard with a fake name service.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TOPIC_NAMES } from '../../src/modules/developers/index.ts';
import { createDevKit, MADE_ENDPOINT, PUBLIC_ADDRESS, type DevKit, type Received, type Shop } from './kit.ts';

/** Names that resolve to private addresses, as a hostile or rebinding name service would. */
const names: Record<string, readonly string[]> = {};

let kit: DevKit;
let shop: Shop;
beforeAll(async () => {
  kit = await createDevKit({
    guard: {
      resolve: (host) => Promise.resolve(names[host] ?? [PUBLIC_ADDRESS]),
    },
  });
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});
beforeEach(async () => {
  kit.receiver.requests.length = 0;
  kit.receiver.status = 200;
  kit.receiver.delayMs = 0;
  // One test's endpoints do not send in the next.
  await kit.rows('UPDATE webhook_endpoints SET enabled = false');
});

const owner = (of: Shop = shop) => of.merchant.owner.sessionToken;

async function endpoint(topics: readonly string[], of: Shop = shop, url = 'https://hooks.example.com/in'): Promise<{ id: string; secret: string }> {
  const made = await kit.call({ method: 'POST', url: `${of.base}/webhooks`, token: owner(of), body: { url, topics } });
  if (made.status !== 201) throw new Error(made.text);
  const body = MADE_ENDPOINT.parse(made.body);
  return { id: body.endpoint.id, secret: body.secret };
}

const sendTest = async (id: string, of: Shop = shop) => {
  const made = await kit.call({ method: 'POST', url: `${of.base}/webhooks/${id}/test`, token: owner(of) });
  if (made.status !== 200) throw new Error(made.text);
  return z.object({ deliveryId: z.string() }).parse(made.body).deliveryId;
};

const deliveryOf = async (id: string) =>
  (await kit.rows<{ status: string; attempts: number; response_status: number | null; error_code: string | null; next_attempt_at: Date }>('SELECT status, attempts, response_status, error_code, next_attempt_at FROM webhook_deliveries WHERE id = $1', [id]))[0];

const BODY = z.object({ topic: z.string(), event_id: z.string(), occurred_at: z.string(), resource: z.object({ type: z.string(), id: z.string() }), data: z.unknown() });

function present(request: Received | undefined): Received {
  if (request === undefined) throw new Error('nothing was received');
  return request;
}

/** A receiver written from the words of spec 18.12 alone. */
function verifies(secrets: readonly string[], request: Received, nowSeconds: number): boolean {
  const timestamp = Number(request.headers['arabfy-webhook-timestamp']);
  if (!Number.isInteger(timestamp) || Math.abs(nowSeconds - timestamp) > 300) return false;
  const given = String(request.headers['arabfy-webhook-signature']).split(',');
  return secrets.some((secret) => {
    const expected = Buffer.from(`v1=${createHmac('sha256', secret).update(`${String(timestamp)}.${request.body}`).digest('hex')}`);
    return given.some((one) => Buffer.from(one).length === expected.length && timingSafeEqual(Buffer.from(one), expected));
  });
}

const seconds = (): number => Math.floor(kit.http.h.clock.now().getTime() / 1000);

describe('a delivery', () => {
  it('carries the resource as its read route shows it, with the topic, the event and its time', async () => {
    const { id, secret } = await endpoint(['order.created', 'product.changed']);
    const order = await kit.place(shop);
    await kit.settle();
    await kit.deliver();
    const got = kit.receiver.requests.find((r) => r.headers['arabfy-webhook-topic'] === 'order.created');
    const body = BODY.parse(JSON.parse(got?.body ?? '{}'));
    const route = await kit.call({ url: `${shop.base}/sales/orders/${order.orderId}`, token: owner() });
    expect(body.topic).toBe('order.created');
    expect(body.resource).toEqual({ type: 'order', id: order.orderId });
    expect(body.data).toEqual(route.body);
    const event = await kit.rows<{ id: string; created_at: Date }>("SELECT id, created_at FROM outbox_events WHERE type = 'order.created' AND entity_id = $1", [order.orderId]);
    expect(body.event_id).toBe(event[0]?.id);
    expect(body.occurred_at).toBe(event[0]?.created_at.toISOString());
    expect(got?.headers['content-type']).toBe('application/json');
    expect(got?.path).toBe('/in');
    expect(verifies([secret], present(got), seconds())).toBe(true);
    const log = await kit.call({ url: `${shop.base}/webhooks/${id}/deliveries`, token: owner() });
    expect(log.text).not.toContain('never-kept');
  });

  it('has the resource of every topic', async () => {
    const own = await kit.shop();
    const { id } = await endpoint(['order.created'], own);
    const order = await kit.place(own);
    const resources: Record<string, string> = {
      'order.created': order.orderId,
      'order.status_changed': order.orderId,
      'order.cancelled': order.orderId,
      'payment.captured': order.orderId,
      'refund.recorded': order.orderId,
      'return.completed': order.orderId,
      'shipment.changed': order.orderId,
      'product.changed': own.productId,
      'inventory.low': own.variantId,
    };
    expect(Object.keys(resources)).toEqual([...TOPIC_NAMES]);
    for (const [topic, resource] of Object.entries(resources)) {
      await kit.rows(
        'INSERT INTO webhook_deliveries (store_id, id, endpoint_id, event_id, topic, resource_id, next_attempt_at, occurred_at, created_at) VALUES ($1, gen_random_uuid(), $2, gen_random_uuid(), $3, $4, $5, $5, $5)',
        [own.merchant.storeId, id, topic, resource, kit.http.h.clock.now()],
      );
    }
    await kit.deliver();
    const got = kit.receiver.requests.map((r) => BODY.parse(JSON.parse(r.body)));
    expect(got.map((b) => b.topic).toSorted()).toEqual([...TOPIC_NAMES].toSorted());
    for (const body of got) expect(body.data, body.topic).not.toBeNull();
  });

  it('is signed so that a receiver accepts it, and refuses a changed body, another secret or an old time', async () => {
    const { id, secret } = await endpoint(['order.created']);
    await sendTest(id);
    await kit.deliver();
    const got = present(kit.receiver.requests[0]);
    expect(got.headers['arabfy-webhook-topic']).toBe('webhook.test');
    expect(verifies([secret], got, seconds())).toBe(true);
    expect(verifies([secret], { ...got, body: `${got.body} ` }, seconds())).toBe(false);
    expect(verifies([`whsec_${'x'.repeat(43)}`], got, seconds())).toBe(false);
    expect(verifies([secret], got, seconds() + 301)).toBe(false);
  });

  it('signs with the old and the new secret for 24 hours after a rotation, then with the new one', async () => {
    const { id, secret: old } = await endpoint(['order.created']);
    const rotated = await kit.call({ method: 'POST', url: `${shop.base}/webhooks/${id}/rotate-secret`, token: owner() });
    const fresh = z.object({ secret: z.string() }).parse(rotated.body).secret;
    expect(fresh).not.toBe(old);
    await sendTest(id);
    await kit.deliver();
    const during = present(kit.receiver.requests[0]);
    expect(verifies([old], during, seconds())).toBe(true);
    expect(verifies([fresh], during, seconds())).toBe(true);
    kit.http.h.clock.advance(24 * 3_600_000 + 1000);
    await sendTest(id);
    await kit.deliver();
    const after = present(kit.receiver.requests[1]);
    expect(verifies([old], after, seconds())).toBe(false);
    expect(verifies([fresh], after, seconds())).toBe(true);
  });
});

describe('where a delivery may go', () => {
  it.each([
    ['private.example.com', ['10.0.0.5']],
    ['meta.example.com', ['169.254.169.254']],
    ['loop.example.com', ['127.0.0.1']],
    ['mixed.example.com', [PUBLIC_ADDRESS, '192.168.1.1']],
  ])('is refused when %s resolves inside', async (host, addresses) => {
    names[host] = addresses;
    const { id } = await endpoint(['order.created'], shop, `https://${host}/in`);
    const delivery = await sendTest(id);
    await kit.deliver();
    expect(kit.receiver.requests).toHaveLength(0);
    expect(await deliveryOf(delivery)).toMatchObject({ status: 'pending', attempts: 1, error_code: 'blocked_address' });
  });

  it('is checked again at every attempt, so a name that moves inside afterwards is refused', async () => {
    const own = await kit.shop();
    const { id } = await endpoint(['order.created'], own, 'https://rebind.example.com/in');
    kit.receiver.status = 500;
    const delivery = await sendTest(id, own);
    await kit.deliver();
    expect(kit.receiver.requests).toHaveLength(1);
    names['rebind.example.com'] = ['127.0.0.1'];
    kit.http.h.clock.advance(60_000);
    await kit.deliver();
    expect(kit.receiver.requests).toHaveLength(1);
    expect(await deliveryOf(delivery)).toMatchObject({ attempts: 2, error_code: 'blocked_address' });
  });

  it('never follows a redirect', async () => {
    const { id } = await endpoint(['order.created']);
    kit.receiver.status = 302;
    const delivery = await sendTest(id);
    await kit.deliver();
    expect(kit.receiver.requests).toHaveLength(1);
    expect(await deliveryOf(delivery)).toMatchObject({ status: 'pending', response_status: 302, error_code: 'http_status' });
  });
});

describe('a failing receiver', () => {
  it('is tried 8 times with growing waits, then the delivery has failed, with the same id each time', async () => {
    const { id } = await endpoint(['order.created']);
    kit.receiver.status = 500;
    const delivery = await sendTest(id);
    const waits = [30, 120, 600, 1800, 7200, 21_600, 50_400];
    for (const [index, wait] of waits.entries()) {
      await kit.deliver();
      const row = await deliveryOf(delivery);
      expect(row).toMatchObject({ status: 'pending', attempts: index + 1, response_status: 500 });
      const delay = ((row?.next_attempt_at.getTime() ?? 0) - kit.http.h.clock.now().getTime()) / 1000;
      expect(delay).toBeGreaterThanOrEqual(wait * 0.8);
      expect(delay).toBeLessThanOrEqual(wait * 1.2);
      // Not before its time.
      await kit.deliver();
      expect(kit.receiver.requests).toHaveLength(index + 1);
      kit.http.h.clock.advance(wait * 1200);
    }
    await kit.deliver();
    expect(await deliveryOf(delivery)).toMatchObject({ status: 'failed', attempts: 8 });
    kit.http.h.clock.advance(7 * 24 * 3_600_000);
    await kit.deliver();
    expect(kit.receiver.requests).toHaveLength(8);
    expect(new Set(kit.receiver.requests.map((r) => r.headers['arabfy-webhook-id']))).toEqual(new Set([delivery]));
  });

  it('succeeds on a later try, at least once, with the same delivery id', async () => {
    const { id } = await endpoint(['order.created']);
    kit.receiver.status = 503;
    const delivery = await sendTest(id);
    await kit.deliver();
    kit.receiver.status = 204;
    kit.http.h.clock.advance(60_000);
    await kit.deliver();
    expect(await deliveryOf(delivery)).toMatchObject({ status: 'succeeded', attempts: 2, response_status: 204 });
    expect(kit.receiver.requests.map((r) => r.headers['arabfy-webhook-id'])).toEqual([delivery, delivery]);
    await kit.call({ method: 'POST', url: `${shop.base}/webhooks/${id}/deliveries/${delivery}/resend`, token: owner() });
    await kit.deliver();
    expect(kit.receiver.requests.at(-1)?.headers['arabfy-webhook-id']).toBe(delivery);
  });

  it('is switched off after 20 failures in a row, what waits is cancelled, and the owner is told', async () => {
    const own = await kit.shop();
    const { id } = await endpoint(['order.created'], own);
    kit.receiver.status = 500;
    const deliveries: string[] = [];
    for (let i = 0; i < 21; i += 1) deliveries.push(await sendTest(id, own));
    await kit.deliver();
    expect(kit.receiver.requests.length).toBe(20);
    const row = await kit.rows<{ enabled: boolean; disabled_reason: string }>('SELECT enabled, disabled_reason FROM webhook_endpoints WHERE id = $1', [id]);
    expect(row[0]).toEqual({ enabled: false, disabled_reason: 'failures' });
    expect(await kit.rows("SELECT 1 FROM webhook_deliveries WHERE endpoint_id = $1 AND status = 'pending'", [id])).toHaveLength(0);
    const events = await kit.rows<{ payload: { failures: number } }>("SELECT payload FROM outbox_events WHERE type = 'webhook.endpoint_disabled' AND entity_id = $1", [id]);
    expect(events.map((e) => e.payload)).toEqual([{ failures: 20 }]);
    expect((await kit.call({ method: 'POST', url: `${own.base}/webhooks/${id}/test`, token: owner(own) })).status).toBe(409);
    await kit.call({ method: 'PATCH', url: `${own.base}/webhooks/${id}`, token: owner(own), body: { enabled: true } });
    kit.receiver.status = 200;
    await sendTest(id, own);
    await kit.deliver();
    expect(kit.receiver.requests.length).toBe(21);
  });
});

describe('a slow receiver', () => {
  it('holds up no other store', async () => {
    const slow = await kit.shop();
    const quick = await kit.shop();
    const held = await endpoint(['order.created'], slow, 'https://hooks.example.com/slow');
    const free = await endpoint(['order.created'], quick, 'https://hooks.example.com/quick');
    kit.receiver.slowPaths.set('/slow', 3000);
    // The slow one is due first, and both are due in the same run.
    const slowDelivery = await sendTest(held.id, slow);
    kit.http.h.clock.advance(1000);
    const quickDelivery = await sendTest(free.id, quick);
    const started = performance.now();
    await kit.m26a.worker.runDue();
    expect(performance.now() - started).toBeLessThan(2000);
    await expect.poll(async () => (await deliveryOf(quickDelivery))?.status, { timeout: 2000 }).toBe('succeeded');
    expect((await deliveryOf(slowDelivery))?.status).toBe('pending');
    // Nobody sends to the slow one a second time meanwhile.
    expect(await kit.m26a.worker.runDue()).toBe(0);
    await kit.m26a.worker.drain();
  });
});
