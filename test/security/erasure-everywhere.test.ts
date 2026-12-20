// SEC-10, over every table (spec 17, threat G-04): after a shopper is erased, nothing of what they typed is left in ANY
// table of the database, not only the ones the erasure names: not their name, phone, email, address, nor the note they wrote.
// The amounts, the lines and the history stay. The scan is of every column of every row, so a table added later that
// keeps a copy of the shopper fails here without anyone remembering to add it to a list.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import { bootProgram, type Program, type Shop } from './program-kit.ts';

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const TYPED = { name: 'Zahra Unique-Name', phone: '0522233355', email: 'zahra.unique@mail-example.org', city: 'Uniqueville', line1: 'Unique Boulevard 77', notes: 'unique-gate-code-9931', message: 'unique-contact-message-5521' };
const PIECES = [TYPED.name, 'Unique-Name', TYPED.email, 'zahra.unique', TYPED.city, TYPED.line1, TYPED.notes, TYPED.message, '522233355'];

let p: Program;
let shop: Shop;
let owner: Actor;

beforeAll(async () => {
  p = await bootProgram({ scheme: 'http' });
  shop = await p.shop();
  owner = { kind: 'owner', id: shop.accountId, storeId: shop.storeId, scopes: OWNER_SCOPES };
}, 120_000);
afterAll(async () => {
  await p.stop();
});

const send = (host: string, path: string, method = 'GET', body?: string, headers: Record<string, string> = {}) => p.send({ host, path, method, ...(body === undefined ? {} : { body }), headers: { ...(method === 'POST' ? FORM : {}), ...headers } });

/** Every row of every table of the database that holds one of the pieces, as `table: piece`. */
async function tracesOf(pieces: readonly string[]): Promise<string[]> {
  const tables = await p.td.admin.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1");
  const found: string[] = [];
  for (const { table_name: table } of tables.rows) {
    for (const piece of pieces) {
      const hit = await p.td.admin.query(`SELECT 1 FROM "${table}" t WHERE lower(to_jsonb(t)::text) LIKE '%' || lower($1) || '%' LIMIT 1`, [piece]);
      if (hit.rowCount !== 0) found.push(`${table}: ${piece}`);
    }
  }
  return found;
}

describe('SEC-10 everywhere', () => {
  it('leaves no trace of the shopper in any table once they are erased', async () => {
    const added = await send(shop.host, '/cart/add', 'POST', `id=${shop.variantId}&quantity=1`);
    const cart = /__Host-cart=([^;]+)/u.exec(String(added.headers['set-cookie']))?.[1] ?? '';
    const started = await send(shop.host, '/checkout', 'POST', '', { cookie: `__Host-cart=${cart}` });
    const session = new URL(String(started.headers['location'])).pathname;
    const checkoutHost = `checkout.${p.domains.stores}`;
    const key = /name="idempotency_key" value="([^"]+)"/u.exec((await send(checkoutHost, session)).body)?.[1] ?? '';
    const placed = await send(checkoutHost, session, 'POST', new URLSearchParams({ idempotency_key: key, name: TYPED.name, phone: TYPED.phone, email: TYPED.email, city: TYPED.city, line1: TYPED.line1, notes: TYPED.notes, zone_id: shop.zoneId, payment_method: 'cod' }).toString());
    expect(placed.status).toBe(303);
    // The same person writes to the shop through its contact form, and asks to be told of news.
    await send(shop.host, '/contact', 'POST', new URLSearchParams({ name: TYPED.name, email: TYPED.email, phone: TYPED.phone, message: TYPED.message }).toString());
    await send(shop.host, '/newsletter', 'POST', new URLSearchParams({ email: TYPED.email }).toString());
    // The background jobs deliver the order's mail to the merchant and the shopper.
    await vi.waitFor(async () => {
      const open = await p.td.admin.query('SELECT 1 FROM outbox_events WHERE store_id = $1 AND done_at IS NULL', [shop.storeId]);
      expect(open.rows).toHaveLength(0);
      const mails = await p.td.admin.query("SELECT 1 FROM notification_mails WHERE store_id = $1 AND status <> 'sent'", [shop.storeId]);
      expect(mails.rows).toHaveLength(0);
    }, { timeout: 20_000, interval: 100 });

    // The scan means something: before the erasure the shopper IS in the database.
    const before = await tracesOf(PIECES);
    expect(before.some((t) => t.startsWith('orders:'))).toBe(true);
    expect(before.some((t) => t.startsWith('order_addresses:'))).toBe(true);

    const totals = await p.td.admin.query('SELECT id, total_minor::text AS total FROM orders WHERE store_id = $1', [shop.storeId]);
    expect(await p.app.orders.eraseShopper(owner, { phone: TYPED.phone })).toEqual({ orders: 1 });

    expect(await tracesOf(PIECES)).toEqual([]);
    const after = await p.td.admin.query('SELECT id, total_minor::text AS total FROM orders WHERE store_id = $1', [shop.storeId]);
    expect(after.rows).toEqual(totals.rows);
  }, 90_000);
});

describe('SEC-12 everywhere', () => {
  it('leaves no trace of any shopper in any table once the store is purged', async () => {
    const other = await p.shop();
    const added = await send(other.host, '/cart/add', 'POST', `id=${other.variantId}&quantity=1`);
    const cart = /__Host-cart=([^;]+)/u.exec(String(added.headers['set-cookie']))?.[1] ?? '';
    const started = await send(other.host, '/checkout', 'POST', '', { cookie: `__Host-cart=${cart}` });
    const session = new URL(String(started.headers['location'])).pathname;
    const checkoutHost = `checkout.${p.domains.stores}`;
    const key = /name="idempotency_key" value="([^"]+)"/u.exec((await send(checkoutHost, session)).body)?.[1] ?? '';
    const typed = { name: 'Basma Purge-Name', phone: '0533344466', email: 'basma.purge@mail-example.org', city: 'Purgeville', line1: 'Purge Avenue 12', notes: 'purge-gate-code-7714' };
    await send(checkoutHost, session, 'POST', new URLSearchParams({ idempotency_key: key, ...typed, zone_id: other.zoneId, payment_method: 'cod' }).toString());
    await send(other.host, '/contact', 'POST', new URLSearchParams({ name: typed.name, email: typed.email, phone: typed.phone, message: 'purge-contact-message-8812' }).toString());
    await vi.waitFor(async () => {
      expect((await p.td.admin.query('SELECT 1 FROM outbox_events WHERE store_id = $1 AND done_at IS NULL', [other.storeId])).rows).toHaveLength(0);
      expect((await p.td.admin.query("SELECT 1 FROM notification_mails WHERE store_id = $1 AND status <> 'sent'", [other.storeId])).rows).toHaveLength(0);
    }, { timeout: 20_000, interval: 100 });
    const pieces = [typed.name, 'Purge-Name', typed.email, 'basma.purge', typed.city, typed.line1, typed.notes, 'purge-contact-message-8812', '533344466'];
    expect((await tracesOf(pieces)).length).toBeGreaterThan(3);

    // The store is deleted (the retention job's step, with the guards off for the one statement) and purged in its own transaction.
    const client = await p.td.admin.connect();
    try {
      await client.query('ALTER TABLE stores DISABLE TRIGGER USER');
      await client.query("UPDATE stores SET status = 'deleted', deleted_at = now(), closed_at = now() - interval '31 days' WHERE id = $1", [other.storeId]);
      await client.query('ALTER TABLE stores ENABLE TRIGGER USER');
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.store_id', $1, true)", [other.storeId]);
      await client.query('SELECT purge_store_data($1, now())', [other.storeId]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    expect(await tracesOf(pieces)).toEqual([]);
  }, 90_000);
});
