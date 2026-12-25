// ORD-29: the orders list is paged by date and id (keyset), not by skipping rows, and is searched by customer name and
// by a range of dates with an index plan. A page asked for after another never repeats or skips an order, even when the
// orders share one instant or one is made between two pages.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OrderPage } from '../../src/modules/orders/index.ts';
import { planOf, recordQueries, seqScans } from '../load/plan-recorder.ts';
import { closeRig, createOrdersRig, makeShop, makeVariant, place, type OrdersRig } from './kit.ts';

let rig: OrdersRig;
const byId = (a: string, b: string): number => a.localeCompare(b);

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

async function shopWith(count: number, names: readonly string[] = []): Promise<{ readonly shop: Awaited<ReturnType<typeof makeShop>>; readonly ids: readonly string[] }> {
  const shop = await makeShop(rig.catalog);
  const variantId = await makeVariant(rig, { shop, stock: 500 });
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const name = names[i];
    ids.push((await place(rig, { variantId, storeId: shop.storeId, ...(name === undefined ? {} : { name }) })).orderId);
  }
  return { shop, ids };
}

/** Every order of the store as the list should give them: the newest first, the larger id first among the same instant. */
async function expectedOrder(storeId: string): Promise<string[]> {
  const r = await rig.admin.query<{ id: string }>('SELECT id FROM orders WHERE store_id = $1 ORDER BY created_at DESC, id DESC', [storeId]);
  return r.rows.map((row) => row.id);
}

describe('paging by keyset', () => {
  it('gives each order once across pages, in date then id order, even when every order shares one instant', async () => {
    const { shop, ids } = await shopWith(7);
    const seen: string[] = [];
    let page: OrderPage = await rig.orders.listOrders(shop.owner, { limit: 3 });
    for (;;) {
      seen.push(...page.items.map((o) => o.id));
      if (page.next === undefined) break;
      page = await rig.orders.listOrders(shop.owner, { limit: 3, after: page.next });
    }
    expect(seen).toEqual(await expectedOrder(shop.storeId));
    expect(new Set(seen)).toEqual(new Set(ids));
  });

  it('ends with no next when the last page is full, and reports the page size it used', async () => {
    const { shop } = await shopWith(4);
    const first = await rig.orders.listOrders(shop.owner, { limit: 2 });
    expect(first.next).toBeDefined();
    expect(first.limit).toBe(2);
    const last = await rig.orders.listOrders(shop.owner, { limit: 2, after: first.next });
    expect(last.items).toHaveLength(2);
    expect(last.next).toBeUndefined();
  });

  it('does not shift when an order is made between two pages: the new one is not repeated and none is skipped', async () => {
    const { shop, ids } = await shopWith(5);
    const first = await rig.orders.listOrders(shop.owner, { limit: 2 });
    rig.advance(60_000);
    const variantId = await makeVariant(rig, { shop, stock: 10 });
    const made = (await place(rig, { variantId, storeId: shop.storeId })).orderId;
    const rest: string[] = [];
    let page = await rig.orders.listOrders(shop.owner, { limit: 2, after: first.next });
    for (;;) {
      rest.push(...page.items.map((o) => o.id));
      if (page.next === undefined) break;
      page = await rig.orders.listOrders(shop.owner, { limit: 2, after: page.next });
    }
    expect(rest).not.toContain(made);
    expect([...first.items.map((o) => o.id), ...rest].toSorted(byId)).toEqual(ids.toSorted(byId));
    expect((await rig.orders.listOrders(shop.owner, { limit: 1 })).items[0]?.id).toBe(made);
  });

  it('keeps its filters across pages, and refuses a cursor that is not one of its own', async () => {
    const { shop } = await shopWith(5);
    const first = await rig.orders.listOrders(shop.owner, { limit: 2, status: 'pending_confirmation' });
    const second = await rig.orders.listOrders(shop.owner, { limit: 2, status: 'pending_confirmation', after: first.next });
    expect(second.items.every((o) => o.status === 'pending_confirmation')).toBe(true);
    for (const after of ['', 'not-a-cursor', Buffer.from('{"at":"x","id":"y"}').toString('base64url')]) {
      await expect(rig.orders.listOrders(shop.owner, { after }), after).rejects.toMatchObject({ code: 'orders.page_invalid' });
    }
  });

  it('shows another store nothing of this one, whatever cursor it holds', async () => {
    const { shop } = await shopWith(3);
    const other = await makeShop(rig.catalog);
    const first = await rig.orders.listOrders(shop.owner, { limit: 1 });
    expect((await rig.orders.listOrders(other.owner, { after: first.next })).items).toEqual([]);
  });
});

describe('search by customer name and by date', () => {
  it('finds a name written in part, in any case, and Arabic with or without its marks', async () => {
    const { shop } = await shopWith(4, ['Mohammed Salem', 'Sara Ahmed', 'سعد المطيري', 'أحمد الفهد']);
    const names = async (name: string): Promise<string[]> => (await rig.orders.listOrders(shop.owner, { name })).items.map((o) => o.customerName).toSorted();
    expect(await names('hamm')).toEqual(['Mohammed Salem']);
    expect(await names('SARA')).toEqual(['Sara Ahmed']);
    expect(await names('مطير')).toEqual(['سعد المطيري']);
    expect(await names('احمد')).toEqual(['أحمد الفهد']);
    expect(await names('nobody')).toEqual([]);
  });

  it('takes % and _ as the letters they are, not as wildcards', async () => {
    const { shop } = await shopWith(2, ['Ali', 'Omar']);
    expect((await rig.orders.listOrders(shop.owner, { name: '%' })).items).toEqual([]);
    expect((await rig.orders.listOrders(shop.owner, { name: 'A_i' })).items).toEqual([]);
  });

  it('keeps the orders made from the first instant (included) to the last (not included)', async () => {
    const shop = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop, stock: 100 });
    const made: Date[] = [];
    const ids: string[] = [];
    for (let day = 0; day < 4; day += 1) {
      ids.push((await place(rig, { variantId, storeId: shop.storeId })).orderId);
      made.push(rig.now());
      rig.advance(24 * 3_600_000);
    }
    const within = async (createdFrom?: Date, createdBefore?: Date): Promise<string[]> =>
      (await rig.orders.listOrders(shop.owner, { ...(createdFrom === undefined ? {} : { createdFrom }), ...(createdBefore === undefined ? {} : { createdBefore }) })).items.map((o) => o.id).toSorted(byId);
    const [first = '', second = '', third = '', fourth = ''] = ids;
    expect(await within(made[1], made[3])).toEqual([second, third].toSorted(byId));
    expect(await within(made[2])).toEqual([third, fourth].toSorted(byId));
    expect(await within(undefined, made[1])).toEqual([first]);
  });

  it('pages a search the same way, and combines it with a range', async () => {
    const { shop } = await shopWith(5, ['Nora A', 'Nora B', 'Nora C', 'Other', 'Nora D']);
    const first = await rig.orders.listOrders(shop.owner, { name: 'nora', limit: 3 });
    const rest = await rig.orders.listOrders(shop.owner, { name: 'nora', limit: 3, after: first.next });
    expect([...first.items, ...rest.items].map((o) => o.customerName).toSorted()).toEqual(['Nora A', 'Nora B', 'Nora C', 'Nora D']);
    expect(rest.next).toBeUndefined();
    expect((await rig.orders.listOrders(shop.owner, { name: 'nora', createdFrom: new Date(rig.now().getTime() + 1) })).items).toEqual([]);
  });
});

describe('the plan of the list', () => {
  it('reads orders by an index with no sort, for the plain list, a page after another, a name and a range', async () => {
    const { shop } = await shopWith(40, Array.from({ length: 40 }, (_unused, i) => `Customer ${String(i)}`));
    await rig.admin.query('ANALYZE orders');
    const recorder = recordQueries();
    try {
      const first = await rig.orders.listOrders(shop.owner, { limit: 10 });
      await rig.orders.listOrders(shop.owner, { limit: 10, after: first.next });
      await rig.orders.listOrders(shop.owner, { name: 'customer 3' });
      await rig.orders.listOrders(shop.owner, { createdFrom: new Date(0), createdBefore: new Date(rig.now().getTime() + 1), limit: 10 });
    } finally {
      recorder.stop();
    }
    const lists = recorder.captured().filter((s) => /FROM orders o\b/u.test(s.text) && /ORDER BY/u.test(s.text));
    expect(lists.length).toBeGreaterThanOrEqual(4);
    for (const statement of lists) {
      const plan = await planOf(statement, rig.catalog.stores.td.name);
      expect(seqScans(plan), statement.text).toEqual([]);
    }
    const [firstList] = lists;
    if (firstList === undefined) throw new Error('the list was not sent');
    const plain = await planOf(firstList, rig.catalog.stores.td.name);
    expect(JSON.stringify(plain)).toContain('orders_keyset_idx');
    expect(JSON.stringify(plain)).not.toContain('"Node Type":"Sort"');
  });
});
