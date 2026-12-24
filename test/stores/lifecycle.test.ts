// SEC-11 and SEC-12: only an active store shows its storefront to the public, the
// others say noindex; a closed store is deleted by the worker after 30 days, its
// shoppers' details and files are erased, and its name stays reserved. The
// generated pair-by-pair test is lifecycle-states.test.ts.
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRetention } from '../../src/modules/admin/index.ts';
import { createStoreFileEraser } from '../../src/modules/admin/infra/store-file-eraser.ts';
import { createDiskBlobStore } from '../../src/modules/media/infra/disk-blob-store.ts';
import { createDiskDerivatives } from '../../src/modules/media/infra/disk-derivatives.ts';
import { createPostgresPurge } from '../../src/modules/admin/infra/postgres-purge.ts';
import { STORE_STATUSES } from '../../src/modules/stores/domain/lifecycle.ts';
import { closeRig, countOf, createOrdersRig, freshPhone, makeVariant, place, type OrdersRig } from '../orders/kit.ts';
import { account, adminActor, admin, createRig, DAY, forceStatus, makeActiveStore, makeStore, ownerActor, START, type Rig } from './kit.ts';
import { insertStore } from '../support/tenant-tables.ts';

let rig: Rig;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

describe('SEC-11: who sees a storefront', () => {
  for (const status of STORE_STATUSES) {
    it(`a ${status} store is ${status === 'active' ? 'public' : 'not public, and says noindex'}`, async () => {
      const id = await insertStore(rig.td, `vis-${status.replace('_', '-')}`);
      if (status !== 'pending_review') await forceStatus(rig, id, status, START);
      expect(await rig.service.storefrontVisibility(id)).toEqual({
        status,
        public: status === 'active',
        noindex: status !== 'active',
      });
    });
  }

  it('an unknown store has no visibility at all', async () => {
    expect(await rig.service.storefrontVisibility(randomUUID())).toBeUndefined();
    expect(await rig.service.storefrontVisibility('nope')).toBeUndefined();
  });

  it('a new store is hidden until a platform admin approves it, and hidden again when suspended', async () => {
    const { store } = await makeStore(rig);
    expect((await rig.service.storefrontVisibility(store.id))?.public).toBe(false);
    const actor = adminActor(admin(), store.id);
    await rig.service.approveStore(actor);
    expect((await rig.service.storefrontVisibility(store.id))?.public).toBe(true);
    await rig.service.suspendStore(actor, { reason: 'policy' });
    expect(await rig.service.storefrontVisibility(store.id)).toEqual({ status: 'suspended', public: false, noindex: true });
    await rig.service.unsuspendStore(actor);
    expect((await rig.service.storefrontVisibility(store.id))?.public).toBe(true);
  });

  it('a closed store is not public, and reopening makes it public again', async () => {
    const { owner, store } = await makeActiveStore(rig);
    const actor = ownerActor(owner, store.id);
    await rig.service.closeStore(actor);
    expect((await rig.service.storefrontVisibility(store.id))?.public).toBe(false);
    await rig.service.reopenStore(actor);
    expect((await rig.service.storefrontVisibility(store.id))?.public).toBe(true);
  });
});

describe('the worker deletes what was closed 30 days ago', () => {
  // Stores closed by earlier tests of this file are not this test's business.
  beforeEach(async () => {
    await rig.service.deleteClosedStores(new Date(START.getTime() + 3650 * DAY));
  });

  it('only closed stores past the 30 days, and returns exactly those', async () => {
    rig.clock.set(START);
    const old = await makeActiveStore(rig);
    await rig.service.closeStore(ownerActor(old.owner, old.store.id));
    rig.clock.advance(1 * DAY);
    const recent = await makeActiveStore(rig);
    await rig.service.closeStore(ownerActor(recent.owner, recent.store.id));
    const open = await makeActiveStore(rig);
    const suspended = await makeActiveStore(rig);
    await rig.service.suspendStore(adminActor(admin(), suspended.store.id), { reason: 'x' });

    // Day 30 after the first closing: only the first is due.
    rig.clock.set(new Date(START.getTime() + 30 * DAY));
    expect(await rig.service.deleteClosedStores(rig.clock.now())).toEqual([old.store.id]);
    // Run again: nothing left that is due.
    expect(await rig.service.deleteClosedStores(rig.clock.now())).toEqual([]);
    // A day later the second.
    rig.clock.advance(1 * DAY);
    expect(await rig.service.deleteClosedStores(rig.clock.now())).toEqual([recent.store.id]);

    const statuses = await rig.td.admin.query<{ id: string; status: string }>('SELECT id, status FROM stores WHERE id = ANY($1)', [
      [old.store.id, recent.store.id, open.store.id, suspended.store.id],
    ]);
    expect(Object.fromEntries(statuses.rows.map((r) => [r.id, r.status]))).toEqual({
      [old.store.id]: 'deleted',
      [recent.store.id]: 'deleted',
      [open.store.id]: 'active',
      [suspended.store.id]: 'suspended',
    });
  });

  it('records the deletion in the audit log as the worker', async () => {
    rig.clock.set(START);
    const { owner, store } = await makeActiveStore(rig);
    await rig.service.closeStore(ownerActor(owner, store.id));
    rig.clock.advance(30 * DAY);
    await rig.service.deleteClosedStores(rig.clock.now());
    const rows = await rig.td.admin.query('SELECT action, actor_id, actor_kind, details FROM audit_log WHERE store_id = $1 AND action = $2', [
      store.id,
      'store.deleted',
    ]);
    expect(rows.rows).toEqual([{ action: 'store.deleted', actor_id: null, actor_kind: 'worker', details: { actorKind: 'worker' } }]);
  });

  it('a store reopened in time is not deleted', async () => {
    rig.clock.set(START);
    const { owner, store } = await makeActiveStore(rig);
    const actor = ownerActor(owner, store.id);
    await rig.service.closeStore(actor);
    rig.clock.advance(29 * DAY);
    await rig.service.reopenStore(actor);
    rig.clock.advance(5 * DAY);
    expect(await rig.service.deleteClosedStores(rig.clock.now())).toEqual([]);
  });

  it('too late to reopen: the owner is told so', async () => {
    rig.clock.set(START);
    const { owner, store } = await makeActiveStore(rig);
    const actor = ownerActor(owner, store.id);
    await rig.service.closeStore(actor);
    rig.clock.advance(30 * DAY);
    await expect(rig.service.reopenStore(actor)).rejects.toMatchObject({ kind: 'conflict', code: 'store.retention_over' });
  });

  it('SEC-12 (the name): a deleted store keeps its subdomain reserved', async () => {
    rig.clock.set(START);
    const { owner, store } = await makeActiveStore(rig, account(), { subdomain: 'sec-twelve' });
    await rig.service.closeStore(ownerActor(owner, store.id));
    rig.clock.advance(31 * DAY);
    await rig.service.deleteClosedStores(rig.clock.now());
    await expect(rig.service.createStore(account(), { name: 'Squatter', subdomain: 'sec-twelve', currency: 'SAR' })).rejects.toMatchObject({
      code: 'store.subdomain_held',
    });
  });
});

describe('SEC-12: what the 31st day erases', () => {
  let orders: OrdersRig;
  let root: string;

  beforeAll(async () => {
    orders = await createOrdersRig();
    root = await mkdtemp(join(tmpdir(), 'sec12-'));
  });

  afterAll(async () => {
    await closeRig(orders);
    await rm(root, { recursive: true, force: true });
  });

  /** A closed shop with a shopper's order, a contact message, a stored picture and an attached file, on disk and in the tables. */
  async function closedShop(closeAt: Date) {
    orders.catalog.stores.clock.set(START);
    const { owner, store } = await makeActiveStore(orders.catalog.stores);
    const shop = { storeId: store.id, owner: ownerActor(owner, store.id) };
    const variantId = await makeVariant(orders, { shop });
    const phone = freshPhone();
    const placed = await place(orders, { variantId, phone, name: 'سعد الفريد', storeId: store.id });
    await orders.orders.blockPhone(shop.owner, { phone });
    const sha = 'ab'.repeat(32);
    const key = `${store.id}/${sha}`;
    const raw = orders.admin;
    await raw.query(`INSERT INTO media_objects (store_id, id, kind, content_type, byte_size, width, height, sha256, storage_key, created_at) VALUES ($1, $2, 'image', 'image/png', 5, 10, 10, $3, $4, now())`, [store.id, randomUUID(), sha, key]);
    await raw.query(`INSERT INTO form_submissions (store_id, id, kind, name, email, phone, message, ip_hash) VALUES ($1, $2, 'contact', 'منى', 'mona@example.com', '0500000000', 'مرحبا', $3)`, [store.id, randomUUID(), 'c'.repeat(64)]);
    await raw.query(`INSERT INTO build_attachments (store_id, id, file_name, media_type, byte_size, bytes, created_by, created_at) VALUES ($1, $2, 'list.csv', 'text/csv', 3, '\\x616263', $3, now())`, [store.id, randomUUID(), owner.id]);
    await mkdir(join(root, 'blobs', store.id), { recursive: true });
    await writeFile(join(root, 'blobs', store.id, sha), 'png');
    await mkdir(join(root, 'derived', store.id, sha), { recursive: true });
    await writeFile(join(root, 'derived', store.id, sha, '320.webp'), 'webp');
    orders.catalog.stores.clock.set(closeAt);
    await orders.catalog.stores.service.closeStore(shop.owner);
    return { store, shop, placed, phone, sha };
  }

  function retentionOver(failFiles = false) {
    const files = createStoreFileEraser({ blobs: createDiskBlobStore(join(root, 'blobs')), derivatives: createDiskDerivatives(join(root, 'derived')) });
    return createRetention({
      stores: orders.catalog.stores.service,
      purge: createPostgresPurge(orders.catalog.stores.td.db),
      files: failFiles ? { eraseStoreFiles: () => Promise.reject(new Error('disk is gone')) } : files,
      clock: orders.catalog.stores.clock,
    });
  }

  it('erases the shopper details and the files of a store closed 31 days, keeps the amounts, and keeps the name', async () => {
    const shop = await closedShop(START);
    const clock = orders.catalog.stores.clock;
    clock.set(new Date(START.getTime() + 31 * DAY));
    const totals = await orders.admin.query('SELECT total_minor::text FROM orders WHERE id = $1', [shop.placed.orderId]);

    const result = await retentionOver().run();
    expect(result.deleted).toContain(shop.store.id);
    expect(result.purged).toContain(shop.store.id);

    const order = await orders.admin.query('SELECT contact_name, phone, contact_email, total_minor::text FROM orders WHERE id = $1', [shop.placed.orderId]);
    expect(order.rows).toEqual([{ contact_name: '—', phone: '+00000000', contact_email: '', total_minor: totals.rows[0]?.total_minor }]);
    const address = await orders.admin.query('SELECT city, line1 FROM order_addresses WHERE order_id = $1', [shop.placed.orderId]);
    expect(address.rows).toEqual([{ city: '—', line1: '—' }]);
    for (const table of ['order_blocklist', 'form_submissions', 'build_attachments', 'media_objects']) {
      expect(await countOf(orders, table, 'store_id = $1', [shop.store.id]), table).toBe(0);
    }
    await expect(stat(join(root, 'blobs', shop.store.id))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(join(root, 'derived', shop.store.id))).rejects.toMatchObject({ code: 'ENOENT' });
    const row = await orders.admin.query('SELECT status, data_purged_at FROM stores WHERE id = $1', [shop.store.id]);
    expect(row.rows[0]).toMatchObject({ status: 'deleted' });
    expect(row.rows[0]?.data_purged_at).toBeInstanceOf(Date);
    // The subdomain stays reserved.
    await expect(orders.catalog.stores.service.createStore(account(), { name: 'Squatter', subdomain: shop.store.subdomain, currency: 'SAR' })).rejects.toMatchObject({ code: 'store.subdomain_held' });
    // Nothing is left to do the next time.
    expect(await retentionOver().run()).toEqual({ deleted: [], purged: [] });
  });

  it('erases nothing before the 31st day, and nothing of a store that was reopened', async () => {
    const early = await closedShop(START);
    const clock = orders.catalog.stores.clock;
    clock.set(new Date(START.getTime() + 29 * DAY));
    const reopened = early;
    await orders.catalog.stores.service.reopenStore(reopened.shop.owner);
    clock.set(new Date(START.getTime() + 60 * DAY));
    const result = await retentionOver().run();
    expect(result.purged).not.toContain(early.store.id);
    expect((await orders.admin.query('SELECT contact_name FROM orders WHERE id = $1', [early.placed.orderId])).rows).toEqual([{ contact_name: 'سعد الفريد' }]);
    await stat(join(root, 'blobs', early.store.id, early.sha));
  });

  it('a purge that failed halfway is found and finished the next time', async () => {
    const shop = await closedShop(new Date(START.getTime() + 60 * DAY));
    orders.catalog.stores.clock.set(new Date(START.getTime() + 91 * DAY));
    await expect(retentionOver(true).run()).rejects.toThrow('disk is gone');
    // The store is deleted, its rows are not yet marked purged, and the files are still there.
    expect((await orders.admin.query('SELECT status FROM stores WHERE id = $1', [shop.store.id])).rows).toEqual([{ status: 'deleted' }]);
    await stat(join(root, 'blobs', shop.store.id, shop.sha));
    const result = await retentionOver().run();
    expect(result.purged).toContain(shop.store.id);
    await expect(stat(join(root, 'blobs', shop.store.id))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await orders.admin.query('SELECT contact_name FROM orders WHERE id = $1', [shop.placed.orderId])).rows).toEqual([{ contact_name: '—' }]);
  });

  it('only a deleted store can be purged: the function refuses an active one', async () => {
    const live = await makeActiveStore(orders.catalog.stores);
    await expect(
      orders.catalog.stores.td.db.withStore(live.store.id, (tx) => sql`SELECT purge_store_data(${live.store.id}::uuid, now())`.execute(tx)),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
