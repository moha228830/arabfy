// UI-15: the facts behind the «start here» list come in the one overview read, not in one panel call each.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOverviewService, type OverviewService } from '../../src/modules/overview/index.ts';
import { createPostgresOverview } from '../../src/modules/overview/infra/postgres-overview.ts';
import { closeRig, createOrdersRig, makeShop, makeVariant, ZONE_ID, type OrdersRig } from '../orders/kit.ts';

let rig: OrdersRig;
let overview: OverviewService;

beforeAll(async () => {
  rig = await createOrdersRig();
  overview = createOverviewService({ repository: createPostgresOverview(rig.catalog.stores.td.db), clock: { now: () => rig.now() } });
});
afterAll(async () => {
  await closeRig(rig);
});

describe('what a new store still has to do', () => {
  it('starts with nothing done, and publishes only an active store', async () => {
    const shop = await makeShop(rig.catalog);
    const view = await overview.read(shop.owner);
    expect(view.setup).toMatchObject({ product: false, zone: false, payment: false });
    await rig.admin.query("UPDATE stores SET status = 'pending_review' WHERE id = $1", [shop.storeId]);
    expect((await overview.read(shop.owner)).setup.published).toBe(false);
    await rig.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [shop.storeId]);
    expect((await overview.read(shop.owner)).setup.published).toBe(true);
  });

  it('marks a product, an active delivery zone, a payment arrangement and an active store as done', async () => {
    const shop = await makeShop(rig.catalog);
    await makeVariant(rig, { shop });
    await rig.admin.query("INSERT INTO delivery_zones (store_id, id, name_ar, fee_amount, active) VALUES ($1, $2, 'منطقة', 0, false)", [shop.storeId, ZONE_ID]);
    expect((await overview.read(shop.owner)).setup).toMatchObject({ product: true, zone: false, payment: false });
    await rig.admin.query('UPDATE delivery_zones SET active = true WHERE store_id = $1', [shop.storeId]);
    await rig.admin.query("INSERT INTO order_settings (store_id, manual_payment_instructions) VALUES ($1, 'حوّل إلى الحساب') ON CONFLICT (store_id) DO UPDATE SET manual_payment_instructions = 'حوّل'", [shop.storeId]);
    expect((await overview.read(shop.owner)).setup).toMatchObject({ product: true, zone: true, payment: true });
  });
});
