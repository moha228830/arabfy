// CAT-12: the product list pages by (created_at, id), not by skipping rows: every product comes once, even when
// several share a creation time and when a product is added between two pages.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCatalogRig, makeShop, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let shop: Shop;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

async function seed(count: number, createdAt: string): Promise<string[]> {
  const ids: string[] = [];
  for (let n = 0; n < count; n += 1) {
    const id = randomUUID();
    ids.push(id);
    await rig.stores.td.admin.query(
      `INSERT INTO catalog_products (store_id, id, handle, status, title_en, created_at, updated_at) VALUES ($1, $2, $3, 'draft', $4, $5, $5)`,
      [shop.storeId, id, `h-${id}`, `P ${String(n)}`, createdAt],
    );
  }
  return ids;
}

describe('CAT-12: keyset pages', () => {
  it('lists every product once when many share one creation time', async () => {
    const ids = await seed(23, '2026-01-01T00:00:00Z');
    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const page = await rig.catalog.listProducts(shop.owner, { limit: 5, ...(after === undefined ? {} : { after }) });
      seen.push(...page.items.map((p) => p.id));
      after = page.next ?? undefined;
      pages += 1;
    } while (after !== undefined);
    expect(pages).toBe(5);
    expect(seen.toSorted()).toEqual(ids.toSorted());
    expect(new Set(seen).size).toBe(23);
  });

  it('does not repeat or skip a product when one is added between two pages', async () => {
    const first = await rig.catalog.listProducts(shop.owner, { limit: 10 });
    const [added] = await seed(1, '2027-01-01T00:00:00Z');
    const second = await rig.catalog.listProducts(shop.owner, { limit: 10, ...(first.next === null ? {} : { after: first.next }) });
    const firstIds = first.items.map((p) => p.id);
    expect(second.items.every((p) => !firstIds.includes(p.id))).toBe(true);
    expect(second.items.map((p) => p.id)).not.toContain(added);
    const ordered = [...first.items, ...second.items].map((p) => p.createdAt.getTime());
    expect(ordered).toEqual(ordered.toSorted((a, b) => b - a));
  });

  it('says there is no next page at the end, and keeps the total', async () => {
    const all = await rig.catalog.listProducts(shop.owner, { limit: 200 });
    expect(all.next).toBeNull();
    expect(all.total).toBe(all.items.length);
    const exact = await rig.catalog.listProducts(shop.owner, { limit: all.items.length });
    expect(exact.next).toBeNull();
  });

  it('pages inside a status the same way', async () => {
    const page = await rig.catalog.listProducts(shop.owner, { status: 'draft', limit: 4 });
    expect(page.items).toHaveLength(4);
    const next = await rig.catalog.listProducts(shop.owner, { status: 'draft', limit: 4, ...(page.next === null ? {} : { after: page.next }) });
    expect(next.items.every((p) => !page.items.some((q) => q.id === p.id))).toBe(true);
  });

  it('refuses a cursor it did not make', async () => {
    await expect(rig.catalog.listProducts(shop.owner, { after: 'not-a-cursor' })).rejects.toMatchObject({ code: 'catalog.cursor_invalid' });
  });
});
