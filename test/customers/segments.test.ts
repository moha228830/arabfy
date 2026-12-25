// CUS-4: a segment is a rule about customers. One pure function says who is in it; the list asks the database the
// same question in SQL; this test holds the two to the same answer for a spread of rules.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { matchesSegment, parseRules, type SegmentRules } from '../../src/modules/customers/index.ts';
import { customersMethods } from '../../src/modules/customers/infra/customers-sql.ts';
import { z } from 'zod';
import { AppError } from '../../src/kernel/errors.ts';
import { bodyAs, createCustomersKit, sales, token, type CustomersKit, type Shop } from './kit.ts';

let kit: CustomersKit;
let shop: Shop;
const ids: Record<string, string> = {};

beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
  const clock = kit.http.h.clock;
  const placeFor = async (name: string, phone: string, options: Parameters<CustomersKit['place']>[1] = {}): Promise<string> => {
    const placed = await kit.place(shop, { phone, name, ...options });
    const r = await kit.admin.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [placed.orderId]);
    const id = r.rows[0]?.customer_id ?? '';
    ids[name] = id;
    return placed.orderId;
  };
  // D: two orders long ago, one cancelled.
  const first = await placeFor('D', '0561000004', { city: 'الدمام', line1: 'شارع الظهران 100' });
  await kit.drive(shop, first, [{ action: 'confirm' }, { action: 'cancel' }]);
  await placeFor('D', '0561000004', { city: 'الدمام', line1: 'شارع الظهران 100' });
  clock.advance(40 * 24 * 3_600_000);
  // B: one order a month later.
  await placeFor('B', '0561000002', { city: 'جدة', line1: 'حي الروضة، شارع 12' });
  // A: three orders, the last one fresh.
  for (let i = 0; i < 3; i += 1) {
    const order = await placeFor('A', '0561000001', { quantity: 2 + i, line1: 'شارع الملك فهد، مبنى 4' });
    await kit.drive(shop, order, [{ action: 'confirm' }]);
    clock.advance(3_600_000);
  }
  await kit.customers.updateCustomer(shop.merchant.actor, ids['A'] ?? '', { tags: ['VIP'] });
  await kit.customers.updateCustomer(shop.merchant.actor, ids['B'] ?? '', { tags: ['جملة', 'vip'] });
  // C: a customer with no order at all.
  const c = randomUUID();
  await kit.admin.query("INSERT INTO customers (store_id, id, phone, name) VALUES ($1, $2, '+966561000003', 'C')", [shop.merchant.storeId, c]);
  ids['C'] = c;
});
afterAll(async () => {
  await kit.close();
});

const NOW_MINUS = (days: number): string => new Date(kit.http.h.clock.now().getTime() - days * 24 * 3_600_000).toISOString();

async function inSql(rules: SegmentRules): Promise<string[]> {
  const rows = await kit.http.h.td.db.withStore(shop.merchant.storeId, (tx) => customersMethods(tx, shop.merchant.storeId).list({ segment: rules, limit: 100 }));
  return rows.map((r) => r.id).toSorted();
}

async function inCode(rules: SegmentRules): Promise<string[]> {
  const found: string[] = [];
  for (const id of Object.values(ids)) {
    const facts = await kit.http.h.td.db.withStore(shop.merchant.storeId, (tx) => customersMethods(tx, shop.merchant.storeId).facts(id));
    if (facts !== undefined && matchesSegment(rules, facts)) found.push(id);
  }
  return found.toSorted();
}

const names = (found: readonly string[]): string[] => Object.entries(ids).filter(([, id]) => found.includes(id)).map(([name]) => name).toSorted();

const RULES: readonly (readonly [string, () => Record<string, unknown>, readonly string[]])[] = [
  ['no condition: everybody', () => ({}), ['A', 'B', 'C', 'D']],
  ['three orders or more', () => ({ ordersMin: 3 }), ['A']],
  ['at most one order', () => ({ ordersMax: 1 }), ['B', 'C']],
  ['no order at all', () => ({ ordersMax: 0 }), ['C']],
  ['spent at least 100.00', () => ({ spentMinMinor: '10000' }), ['A']],
  ['spent at most 30.00 (the cancelled order is not spent)', () => ({ spentMaxMinor: '3000' }), ['B', 'C', 'D']],
  ['last order before 30 days ago', () => ({ lastOrderBefore: NOW_MINUS(30) }), ['D']],
  ['last order after 30 days ago', () => ({ lastOrderAfter: NOW_MINUS(30) }), ['A', 'B']],
  ['tagged vip, whatever the case', () => ({ tag: 'VIP' }), ['A', 'B']],
  ['has used an address in Jeddah', () => ({ city: 'جدة' }), ['B']],
  ['two conditions together', () => ({ ordersMin: 1, tag: 'vip', spentMinMinor: '5000' }), ['A']],
];

describe('CUS-4: segments', () => {
  for (const [what, rules, expected] of RULES) {
    it(`${what}: the same members in code and in SQL`, async () => {
      const parsed = parseRules(rules());
      const sqlAnswer = await inSql(parsed);
      expect(names(sqlAnswer)).toEqual(expected);
      expect(await inCode(parsed)).toEqual(sqlAnswer);
    });
  }

  it('refuses a rule that is not one', () => {
    for (const bad of [[], 'x', { colour: 'red' }, { ordersMin: -1 }, { ordersMin: 5, ordersMax: 2 }, { spentMinMinor: '1.5' }, { lastOrderBefore: 'yesterday' }, { tag: '' }, { lastOrderAfter: '2030-01-02', lastOrderBefore: '2030-01-01' }]) {
      let code = 'accepted';
      try {
        parseRules(bad);
      } catch (error) {
        code = error instanceof AppError ? error.code : 'other';
      }
      expect(code, JSON.stringify(bad)).toBe('customers.segment_rules_invalid');
    }
  });

  it('saves, lists with its member count, filters the list, and tells a customer which segments they are in', async () => {
    // The clock hopped weeks ahead while the shop was built; the owner's session lapsed on the way.
    await kit.admin.query("UPDATE sessions SET expires_at = now() + interval '3650 days'");
    const make = await kit.panel(token(shop), 'POST', `${sales(shop)}/segments`, { name: 'الأوفياء', rules: { ordersMin: 3 } });
    expect(make.status, JSON.stringify(make.body)).toBe(201);
    const segment = bodyAs(z.object({ id: z.string(), members: z.number() }), make.body);
    expect(segment.members).toBe(1);
    const listed = await kit.customers.listCustomers(shop.merchant.actor, { segmentId: segment.id });
    expect(listed.items.map((c) => c.id)).toEqual([ids['A']]);
    const detail = await kit.customers.getCustomer(shop.merchant.actor, ids['A'] ?? '');
    expect(detail.segments.map((s) => s.name)).toEqual(['الأوفياء']);
    expect((await kit.customers.getCustomer(shop.merchant.actor, ids['B'] ?? '')).segments).toEqual([]);

    const renamed = await kit.panel(token(shop), 'PUT', `${sales(shop)}/segments/${segment.id}`, { name: 'الأوفياء', rules: { ordersMin: 1 } });
    expect(bodyAs(z.object({ members: z.number() }), renamed.body).members).toBe(3);
    const taken = await kit.panel(token(shop), 'POST', `${sales(shop)}/segments`, { name: 'الأوفياء', rules: {} });
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({ code: 'customers.segment_name_taken' });
    expect((await kit.panel(token(shop), 'DELETE', `${sales(shop)}/segments/${segment.id}`)).status).toBe(204);
    expect((await kit.panel(token(shop), 'DELETE', `${sales(shop)}/segments/${segment.id}`)).status).toBe(404);
  });
});
