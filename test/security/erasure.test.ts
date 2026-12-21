// SEC-10: erasing a shopper's data (spec 17). After it, no name, no phone and no
// address of that shopper is left in the orders, the events or anything the shop
// can export, and the amounts, the lines and the history stay. The same function
// is the only door: the application role cannot rewrite those columns itself.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { isCurrencyCode } from '../../src/kernel/money/currencies.ts';
import { formatMoney, money } from '../../src/kernel/money/money.ts';
import { createExportService } from '../../src/modules/export/index.ts';
import { createPostgresExport } from '../../src/modules/export/infra/postgres-export.ts';
import { actorWith, closeRig, completedOrder, countOf, createOrdersRig, freshPhone, makeVariant, normalised, otherShop, place, type OrdersRig } from '../orders/kit.ts';

let rig: OrdersRig;
let variant: string;

const NAME = 'سعد الفريد';
const ADDRESS_LINE = 'شارع الملك فهد، مبنى 4';

beforeAll(async () => {
  rig = await createOrdersRig();
  variant = await makeVariant(rig);
});

afterAll(async () => {
  await closeRig(rig);
});

interface Everything {
  readonly orders: string;
  readonly events: string;
  readonly exported: string;
}

/** Every place the shop can hand a shopper's details out: the tables, the events, and what the panel reads and prints. */
async function readEverything(orderIds: readonly string[]): Promise<Everything> {
  const tables = await rig.admin.query<{ doc: unknown }>(
    `SELECT to_jsonb(o) || jsonb_build_object('address', to_jsonb(a)) AS doc FROM orders o JOIN order_addresses a ON a.store_id = o.store_id AND a.order_id = o.id
      WHERE o.id = ANY($1::uuid[]) ORDER BY o.number`,
    [orderIds],
  );
  const events = await rig.admin.query<{ doc: unknown }>(`SELECT to_jsonb(e) AS doc FROM outbox_events e WHERE entity_id = ANY($1::uuid[]) ORDER BY created_at, id`, [orderIds]);
  const panel: unknown[] = [];
  for (const id of orderIds) {
    panel.push(await rig.orders.getOrder(rig.owner, id), await rig.orders.orderSheet(rig.owner, id));
  }
  panel.push(await rig.orders.listOrders(rig.owner, { limit: 100, offset: 0 }), await rig.orders.collectionList(rig.owner));
  return { orders: text(tables.rows), events: text(events.rows), exported: text(panel) };
}

const text = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

describe('SEC-10: erasing a shopper', () => {
  it('leaves no name, phone or address anywhere, and keeps the amounts, the lines and the history', async () => {
    const phone = freshPhone();
    const other = freshPhone();
    const first = await place(rig, { variantId: variant, phone, name: NAME, quantity: 2 });
    const second = await completedOrder(rig, variant);
    const mine = await place(rig, { variantId: variant, phone, name: NAME });
    const bystander = await place(rig, { variantId: variant, phone: other, name: 'منى العتيبي' });
    await rig.orders.blockPhone(rig.owner, { phone, reason: 'مرتجعات' });

    const ids = [first.orderId, mine.orderId, bystander.orderId, second];
    const before = await readEverything(ids);
    // The scan means something: before the erasure the shopper IS in the orders and in what the panel reads.
    for (const piece of [NAME, normalised(phone), ADDRESS_LINE]) expect(before.orders + before.exported).toContain(piece);
    // The events were never allowed to hold them: no name, no phone, no address.
    for (const piece of [NAME, normalised(phone), phone, ADDRESS_LINE, 'الرياض']) expect(before.events).not.toContain(piece);
    const totals = await rig.admin.query('SELECT id, total_minor::text, subtotal_minor::text, delivery_minor::text, status FROM orders WHERE id = ANY($1::uuid[]) ORDER BY id', [ids]);
    const lines = await countOf(rig, 'order_lines', 'order_id = ANY($1::uuid[])', [ids]);
    const history = await countOf(rig, 'order_status_history', 'order_id = ANY($1::uuid[])', [ids]);

    const done = await rig.orders.eraseShopper(rig.owner, { phone });
    expect(done).toEqual({ orders: 2 });

    const after = await readEverything(ids);
    const mineAfter = await readEverything([first.orderId, mine.orderId]);
    for (const piece of [NAME, normalised(phone), phone, ADDRESS_LINE, 'الرياض']) {
      expect(mineAfter.orders, piece).not.toContain(piece);
      expect(mineAfter.events, piece).not.toContain(piece);
      expect(mineAfter.exported, piece).not.toContain(piece);
    }
    expect(after.orders).toContain('منى العتيبي');
    // The amounts, the lines and the history are untouched.
    expect((await rig.admin.query('SELECT id, total_minor::text, subtotal_minor::text, delivery_minor::text, status FROM orders WHERE id = ANY($1::uuid[]) ORDER BY id', [ids])).rows).toEqual(totals.rows);
    expect(await countOf(rig, 'order_lines', 'order_id = ANY($1::uuid[])', [ids])).toBe(lines);
    expect(await countOf(rig, 'order_status_history', 'order_id = ANY($1::uuid[])', [ids])).toBe(history);
    // The block list and the returns count named the number: both are gone with it.
    expect(await countOf(rig, 'order_blocklist', 'phone = $1', [normalised(phone)])).toBe(0);
    expect(await countOf(rig, 'order_phone_returns', 'phone = $1', [normalised(phone)])).toBe(0);
    // The panel still lists the erased orders, with their amounts.
    const listed = await rig.orders.listOrders(rig.owner, { limit: 100, offset: 0 });
    expect(listed.items.some((o) => o.id === first.orderId)).toBe(true);
  });

  it('leaves nothing of the shopper in the CSV export, and keeps the amounts', async () => {
    const exports = createExportService({ repository: createPostgresExport(rig.catalog.stores.td.db) });
    const phone = freshPhone();
    const unique = 'نورة الشمري';
    const placed = await place(rig, { variantId: variant, phone, name: unique, quantity: 3 });
    const total = (await rig.admin.query<{ number: string; total_minor: string; currency: string }>('SELECT number::text, total_minor::text, currency FROM orders WHERE id = $1', [placed.orderId])).rows[0];
    if (total === undefined) throw new Error('no order');
    if (!isCurrencyCode(total.currency)) throw new Error('unknown currency ' + total.currency);
    // The export writes amounts as a person reads them (`45.00`), not in the smallest unit.
    const written = formatMoney(money(BigInt(total.total_minor), total.currency));
    const lines = async (kind: 'orders' | 'shoppers'): Promise<string[]> => (await exports.exportCsv(rig.owner, kind)).body.split('\r\n');
    const orderRow = async (): Promise<string> => (await lines('orders')).find((line) => line.includes(',' + written + ',')) ?? '';

    // The scan means something: before the erasure the files hold the shopper.
    for (const piece of [unique, normalised(phone), ADDRESS_LINE, 'الرياض']) expect(await orderRow(), piece).toContain(piece);
    expect((await lines('shoppers')).join('\n')).toContain(unique);

    await rig.orders.eraseShopper(rig.owner, { phone });
    const everything = [...(await lines('orders')), ...(await lines('shoppers'))].join('\n');
    for (const piece of [unique, normalised(phone), phone]) expect(everything, piece).not.toContain(piece);
    // The order is still a row of the file, with its amount and without its address.
    const row = await orderRow();
    expect(row).toContain(',' + written + ',');
    expect(row.startsWith(total.number + ',')).toBe(true);
    for (const piece of [ADDRESS_LINE, 'الرياض']) expect(row, piece).not.toContain(piece);
  });

  it('is recorded in the audit log without any detail of the shopper', async () => {
    const phone = freshPhone();
    await place(rig, { variantId: variant, phone, name: NAME });
    await rig.orders.eraseShopper(rig.owner, { phone });
    const lines = await rig.admin.query<{ details: unknown; action: string; actor_kind: string; entity_type: string }>(
      `SELECT action, actor_kind, entity_type, details FROM audit_log WHERE store_id = $1 AND action = 'customer.erased' ORDER BY created_at DESC LIMIT 1`,
      [rig.shop.storeId],
    );
    expect(lines.rows).toHaveLength(1);
    const row = JSON.stringify(lines.rows[0]);
    for (const piece of [NAME, normalised(phone), phone, ADDRESS_LINE]) expect(row).not.toContain(piece);
    expect(lines.rows[0]?.actor_kind).toBe('owner');
  });

  it('asks for the scope that changes customers, and for a number that is a number', async () => {
    const phone = freshPhone();
    await place(rig, { variantId: variant, phone });
    await expect(rig.orders.eraseShopper(actorWith(rig.shop, ['read_customers', 'read_orders']), { phone })).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(rig.orders.eraseShopper(rig.owner, { phone: 'not a number' })).rejects.toMatchObject({ code: 'orders.phone_invalid' });
    expect(await countOf(rig, 'orders', 'phone = $1', [normalised(phone)])).toBe(1);
  });

  it('touches no other store', async () => {
    const phone = freshPhone();
    const mine = await place(rig, { variantId: variant, phone, name: NAME });
    // A second shop keeps its own copy of the same shopper.
    const shop = await otherShop(rig);
    const foreign = await place(rig, { variantId: await makeVariant(rig, { shop }), phone, name: NAME, storeId: shop.storeId });
    await rig.orders.eraseShopper(rig.owner, { phone });
    const rows = await rig.admin.query<{ id: string; contact_name: string }>('SELECT id, contact_name FROM orders WHERE id = ANY($1::uuid[])', [[mine.orderId, foreign.orderId]]);
    expect(Object.fromEntries(rows.rows.map((r) => [r.id, r.contact_name]))).toEqual({ [mine.orderId]: '—', [foreign.orderId]: NAME });
  });

  it('is the only door: the application role cannot rewrite a shopper itself, flag or no flag', async () => {
    const phone = freshPhone();
    const placed = await place(rig, { variantId: variant, phone, name: NAME });
    const attempt = (statement: ReturnType<typeof sql>) => rig.catalog.stores.td.db.withStore(rig.shop.storeId, (tx) => statement.execute(tx));
    await expect(attempt(sql`UPDATE orders SET phone = '+00000000' WHERE id = ${placed.orderId}`)).rejects.toMatchObject({ code: '23514' });
    await expect(
      rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
        await sql`SELECT set_config('app.order_erasure', 'on', true)`.execute(tx);
        await sql`UPDATE orders SET contact_name = 'x' WHERE id = ${placed.orderId}`.execute(tx);
      }),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(attempt(sql`DELETE FROM order_addresses WHERE order_id = ${placed.orderId}`)).rejects.toMatchObject({ code: '42501' });
    await expect(attempt(sql`SELECT erase_shopper(${rig.shop.storeId}::uuid, '+966500000000')`)).resolves.toBeDefined();
    const other = '99999999-9999-4999-8999-999999999999';
    await expect(attempt(sql`SELECT erase_shopper(${other}::uuid, '+966500000000')`)).rejects.toMatchObject({ code: '42501' });
    expect((await rig.admin.query('SELECT contact_name FROM orders WHERE id = $1', [placed.orderId])).rows).toEqual([{ contact_name: NAME }]);
  });
});
