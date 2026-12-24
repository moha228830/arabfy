// ORD-6 on its schedule (audit: «an unconfirmed order really expires» could not be checked from outside): the timer of
// src/compose/background.ts calls `expireDue` by itself, an order that is still inside its confirmation time is left alone by
// every tick, and the tick after the deadline expires it, gives the stock back and writes the system as the one who did it.
// The clock is the test's own, so the 24 hours pass in a moment; the timer is the real one, set to a short interval.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testProviders } from '../support/provider-calls.ts';
import { DEFAULT_INTERVALS, composeBackground, type Background } from '../../src/compose/background.ts';
import { loadConfig } from '../../src/config.ts';
import { HOUR_MS, closeRig, createOrdersRig, makeVariant, place, rowOf, stockOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;
let background: Background | undefined;
let ticks = 0;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await background?.halt();
  await closeRig(rig);
});

describe('the expiry timer', () => {
  it('runs by itself every minute in the program (the default), first after one minute', () => {
    expect(DEFAULT_INTERVALS.expireMs).toBe(60_000);
  });

  it('leaves an order alone inside its 24 hours and expires it on the first tick after, with nobody calling the use case', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    expect(await stockOf(rig, variantId)).toBe(2);

    background = composeBackground({
      config: loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0' }),
      db: rig.catalog.stores.td.db,
      clock: rig.catalog.stores.clock,
      stores: { deleteClosedStores: () => Promise.resolve([]) },
      orders: {
        expireDue: async () => {
          ticks += 1;
          return rig.orders.expireDue();
        },
      },
      checkout: { sweepIdleCarts: () => Promise.resolve({ stores: 0, carts: 0 }) },
      live: { sweep: () => Promise.resolve(0) },
      providers: testProviders(),
      // Only the expiry runs here; the others are an hour away.
      intervals: { expireMs: 30, dispatchMs: HOUR_MS, workerMs: HOUR_MS, buildSuccessMs: HOUR_MS, liveSweepMs: HOUR_MS, retentionMs: HOUR_MS, retentionFirstMs: HOUR_MS },
    });
    background.begin();

    // Many ticks pass with the order one millisecond inside its time: it stays as it is.
    rig.advance(24 * HOUR_MS - 1);
    await vi.waitFor(() => expect(ticks).toBeGreaterThanOrEqual(5), { timeout: 5000, interval: 20 });
    expect((await rowOf(rig, placed.orderId)).status).toBe('pending_confirmation');
    expect(await stockOf(rig, variantId)).toBe(2);

    // The deadline arrives: a later tick ends it.
    rig.advance(1);
    await vi.waitFor(async () => expect((await rowOf(rig, placed.orderId)).status).toBe('expired'), { timeout: 5000, interval: 20 });
    expect(await stockOf(rig, variantId)).toBe(3);
    const history = await rig.admin.query<{ actor_kind: string; reason: string }>("SELECT actor_kind, reason FROM order_status_history WHERE order_id = $1 AND machine = 'order' AND to_status = 'expired'", [placed.orderId]);
    expect(history.rows).toEqual([{ actor_kind: 'system', reason: 'confirm_timeout' }]);
  }, 30_000);
});
