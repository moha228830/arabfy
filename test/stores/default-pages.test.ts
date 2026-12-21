// A new store has the two pages its theme's footer links to, «من نحن» and «الشحن والتوصيل», live and in both
// languages, so no link of a fresh store is a 404 (audit item 5). They are the merchant's to edit or archive.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRig, makeStore, type Rig } from './kit.ts';

let rig: Rig;

beforeAll(async () => {
  rig = await createRig();
});
afterAll(async () => {
  await rig.td.drop();
});

interface PageRow {
  handle: string;
  status: string;
  title_ar: string;
  title_en: string;
  body_ar: string;
  body_en: string;
  template: string;
}

describe('the default pages of a new store', () => {
  it('are «about» and «shipping», active, with a title and a text in Arabic and in English', async () => {
    const { store } = await makeStore(rig);
    const rows = (await rig.td.db.withStore(store.id, (tx) => sql<PageRow>`SELECT handle, status, title_ar, title_en, body_ar, body_en, template FROM content_pages ORDER BY handle`.execute(tx))).rows;
    expect(rows.map((r) => r.handle)).toEqual(['about', 'shipping']);
    for (const row of rows) {
      expect(row.status).toBe('active');
      expect(row.template).toBe('page');
      for (const text of [row.title_ar, row.title_en, row.body_ar, row.body_en]) expect(text.trim()).not.toBe('');
    }
    expect(rows[0]?.title_ar).toBe('من نحن');
    expect(rows[1]?.title_ar).toBe('الشحن والتوصيل');
  });

  it('say nothing that is not true of every store (no product, no city, no price)', async () => {
    const { store } = await makeStore(rig);
    const rows = (await rig.td.db.withStore(store.id, (tx) => sql<PageRow>`SELECT handle, status, title_ar, title_en, body_ar, body_en, template FROM content_pages`.execute(tx))).rows;
    for (const row of rows) expect(`${row.body_ar} ${row.body_en}`).not.toMatch(/قطر|Qatar|عطور|perfume|\d/u);
  });

  it('are not made twice for one store, and another store has its own', async () => {
    const first = await makeStore(rig);
    const second = await makeStore(rig);
    const count = async (id: string): Promise<number> => Number((await rig.td.db.withStore(id, (tx) => sql<{ n: string }>`SELECT count(*) AS n FROM content_pages`.execute(tx))).rows[0]?.n);
    expect(await count(first.store.id)).toBe(2);
    expect(await count(second.store.id)).toBe(2);
  });
});
