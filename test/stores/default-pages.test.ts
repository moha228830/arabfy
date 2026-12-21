// A new store has the three pages its theme's footer links to, «من نحن», «الشحن والتوصيل» and «تواصل معنا», live and in both
// languages, so no link of a fresh store is a 404 (audit item 5). They are the merchant's to edit or archive.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
  it('are «about», «contact» and «shipping», active, with a title and a text in Arabic and in English', async () => {
    const { store } = await makeStore(rig);
    const rows = (await rig.td.db.withStore(store.id, (tx) => sql<PageRow>`SELECT handle, status, title_ar, title_en, body_ar, body_en, template FROM content_pages ORDER BY handle`.execute(tx))).rows;
    expect(rows.map((r) => r.handle)).toEqual(['about', 'contact', 'shipping']);
    for (const row of rows) {
      expect(row.status).toBe('active');
      // The contact page is the one that shows the contact form (the themes' `page.contact` template).
      expect(row.template).toBe(row.handle === 'contact' ? 'page.contact' : 'page');
      for (const text of [row.title_ar, row.title_en, row.body_ar, row.body_en]) expect(text.trim()).not.toBe('');
    }
    expect(rows[0]?.title_ar).toBe('من نحن');
    expect(rows[1]?.title_ar).toBe('تواصل معنا');
    expect(rows[1]?.title_en).toBe('Contact us');
    expect(rows[2]?.title_ar).toBe('الشحن والتوصيل');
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
    expect(await count(first.store.id)).toBe(3);
    expect(await count(second.store.id)).toBe(3);
  });

  it('are given to a store that was made before, by the migration that adds the contact page, and a page the merchant already has under that handle is left alone', async () => {
    const old = await makeStore(rig);
    const mine = await makeStore(rig);
    await rig.td.admin.query(`DELETE FROM content_pages WHERE handle = 'contact' AND store_id = $1`, [old.store.id]);
    await rig.td.admin.query(`UPDATE content_pages SET title_en = 'Write to us', template = 'page' WHERE handle = 'contact' AND store_id = $1`, [mine.store.id]);
    // The migration is written to be run again: it only adds what is missing.
    const file = fileURLToPath(new URL('../../db/migrations/0036_default_contact_page.sql', import.meta.url));
    await rig.td.admin.query(readFileSync(file, 'utf8'));
    const pick = async (id: string): Promise<PageRow | undefined> =>
      (await rig.td.db.withStore(id, (tx) => sql<PageRow>`SELECT handle, status, title_ar, title_en, body_ar, body_en, template FROM content_pages WHERE handle = 'contact'`.execute(tx))).rows[0];
    expect(await pick(old.store.id)).toMatchObject({ status: 'active', template: 'page.contact', title_ar: 'تواصل معنا' });
    expect(await pick(mine.store.id)).toMatchObject({ title_en: 'Write to us', template: 'page' });
  });
});
