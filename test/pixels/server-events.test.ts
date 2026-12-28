// PXL (spec 18.16): the Conversions API. The server reports the Purchase with the browser's event id, with hashes of the
// shopper only when they agreed to marketing, retries, and never holds up an order.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { closeRig, createMarketingRig, PIXEL_ID, type MarketingRig } from '../marketing/pixels-kit.ts';

let rig: MarketingRig;
beforeAll(async () => {
  rig = await createMarketingRig();
});
afterAll(async () => {
  await closeRig(rig);
});

const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
const sentFor = (orderId: string) => rig.graph.events.flatMap((e) => e.data.map((d): Record<string, unknown> => ({ pixel: e.pixel, ...d }))).filter((d) => d['event_id'] === orderId);
const row = async (orderId: string) => (await rig.admin.query<{ status: string; attempts: number }>('SELECT status, attempts FROM pixel_server_events WHERE order_id = $1', [orderId])).rows[0];
const agrees = (orderId: string) =>
  rig.admin.query("UPDATE customers SET marketing_consent = 'yes', marketing_consent_at = now(), marketing_consent_source = 'merchant' WHERE (store_id, id) IN (SELECT store_id, customer_id FROM orders WHERE id = $1)", [orderId]);

describe('PXL: the server’s Purchase', () => {
  it('queues nothing without the access token', async () => {
    await rig.enableMetaPixel({ token: false });
    const { orderId } = await rig.order();
    await rig.pump();
    expect(await row(orderId)).toBeUndefined();
    expect(rig.graph.events).toEqual([]);
  });

  it('sends one Purchase with the order id as event id, the value and the currency, and no hash of the shopper without consent', async () => {
    await rig.composition.apps.remove(rig.merchant, 'meta_pixel').catch(async () => {
      await rig.composition.apps.pause(rig.merchant, 'meta_pixel');
      await rig.composition.apps.remove(rig.merchant, 'meta_pixel');
    });
    await rig.enableMetaPixel();
    const { orderId, phone } = await rig.order();
    await rig.pump();
    await rig.pump();
    const events = sentFor(orderId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ pixel: PIXEL_ID, event_name: 'Purchase', event_id: orderId, action_source: 'system_generated' });
    const total = (await rig.admin.query<{ t: string; currency: string }>('SELECT total_minor::text AS t, currency FROM orders WHERE id = $1', [orderId])).rows[0];
    expect(events[0]?.['custom_data']).toEqual({ currency: total?.currency, value: Number(total?.t) / 100 });
    expect(events[0]?.['user_data']).toEqual({ external_id: [hash(orderId)] });
    expect(JSON.stringify(rig.graph.events)).not.toContain(phone.replace(/^0/u, ''));
    expect(await row(orderId)).toMatchObject({ status: 'sent' });
  });

  it('adds the hashed phone only when the shopper agreed to marketing', async () => {
    const first = await rig.order();
    await rig.pump();
    await agrees(first.orderId);
    const second = await rig.order({ phone: first.phone });
    await rig.pump();
    // Meta's normalisation of a Saudi mobile number: digits with the country code, no plus and no leading zeros.
    const digits = `966${first.phone.replace(/^(\+?966|0)/u, '')}`;
    const user = z.record(z.string(), z.array(z.string())).parse(sentFor(second.orderId)[0]?.['user_data']);
    expect(user['ph']).toEqual([hash(digits)]);
    expect(JSON.stringify(user)).not.toContain(digits.slice(-8));
  });

  it('retries a failed send and never holds up the order', async () => {
    rig.graph.failWith = 500;
    const { orderId } = await rig.order();
    await rig.pump();
    expect(await row(orderId)).toMatchObject({ status: 'pending', attempts: 1 });
    await rig.orders.perform(rig.merchant, orderId, { action: 'confirm' });
    rig.graph.failWith = undefined;
    rig.catalog.stores.clock.advance(2 * 60_000);
    await rig.pump();
    expect(await row(orderId)).toMatchObject({ status: 'sent' });
    expect(sentFor(orderId)).toHaveLength(1);
  });
});
