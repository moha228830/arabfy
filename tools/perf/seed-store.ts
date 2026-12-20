// The store of the m1 measurement (spec 16): 500 products, a collection of all
// of them and one of twenty, the base theme published, and the store active.
// Used by the perf test and by tools/perf/seed.ts, so both measure one store.
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { GATE_CHECKS } from '../../src/modules/themes/domain/gate-types.ts';
import { PRODUCTS } from './mix.ts';

export const PERF_SUBDOMAIN = 'perf-shop';

const BASE_ROOT = fileURLToPath(new URL('../../themes/base/', import.meta.url));

/** Every text file of themes/base, by theme path. */
export async function readBaseTheme(): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.(liquid|json|css|js)$/u.test(entry.name)) files[relative(BASE_ROOT, path).split(sep).join('/')] = await readFile(path, 'utf8');
    }
  }
  await walk(BASE_ROOT);
  return files;
}

const GATE_PASSED = {
  passed: true,
  contractVersion: 1,
  checks: GATE_CHECKS.map((id) => ({ id, outcome: 'pass', problems: [], ms: 1 })),
  ms: 11,
};

async function seedCatalog(admin: pg.Pool, storeId: string): Promise<void> {
  await admin.query(
    `INSERT INTO catalog_products (store_id, id, handle, status, title_ar, title_en, description_ar, description_en)
     SELECT $1, gen_random_uuid(), 'product-' || g, 'active', 'منتج رقم ' || g, 'Product number ' || g,
            'وصف المنتج رقم ' || g || ' وفيه كلام كثير عن العطور والعود', 'Description of product ' || g || ' with plenty of words about perfume'
     FROM generate_series(1, $2::int) g`,
    [storeId, PRODUCTS],
  );
  await admin.query(
    `INSERT INTO catalog_variants (store_id, id, product_id, position, title_ar, title_en, option_values_ar, option_values_en, price_amount, compare_at_amount, sku, available)
     SELECT $1, gen_random_uuid(), p.id, v, 'حجم ' || v, 'Size ' || v, ARRAY['حجم ' || v], ARRAY['Size ' || v],
            1000 + 250 * v, CASE WHEN v = 1 THEN 2000 END, 'SKU-' || p.handle || '-' || v, 10
     FROM catalog_products p CROSS JOIN generate_series(1, 3) v
     WHERE p.store_id = $1 AND (v = 1 OR substring(p.handle from 9)::int % 2 = 0)`,
    [storeId],
  );
  await admin.query(`UPDATE catalog_products SET option_names_ar = ARRAY['الحجم'], option_names_en = ARRAY['Size'] WHERE store_id = $1`, [storeId]);
  await admin.query(
    `INSERT INTO catalog_product_images (store_id, id, product_id, position, src, alt_ar, alt_en, width, height)
     SELECT $1, gen_random_uuid(), p.id, 0, '/sample-media/oud.png', 'صورة', 'image', 600, 600 FROM catalog_products p WHERE p.store_id = $1`,
    [storeId],
  );
  for (const [handle, limit] of [['perfumes', PRODUCTS], ['gifts', 20]] as const) {
    await admin.query(
      `INSERT INTO catalog_collections (store_id, id, handle, status, position, title_ar, title_en, description_ar, description_en)
       VALUES ($1, gen_random_uuid(), $2, 'active', 0, 'مجموعة ' || $2, 'Collection ' || $2, 'وصف', 'About')`,
      [storeId, handle],
    );
    await admin.query(
      `INSERT INTO catalog_collection_products (store_id, collection_id, product_id, position)
       SELECT $1, c.id, p.id, row_number() OVER (ORDER BY p.handle)
       FROM catalog_collections c JOIN (SELECT id, handle FROM catalog_products WHERE store_id = $1 ORDER BY handle LIMIT $3) p ON true
       WHERE c.store_id = $1 AND c.handle = $2`,
      [storeId, handle, limit],
    );
  }
}

/** Creates the store, publishes the base theme on it and fills the catalogue. Returns the store id and the published version id. */
export async function seedPerfStore(admin: pg.Pool, subdomain: string = PERF_SUBDOMAIN): Promise<{ readonly storeId: string; readonly versionId: string }> {
  const storeId = randomUUID();
  const versionId = randomUUID();
  await admin.query('INSERT INTO stores (id, subdomain, status) VALUES ($1, $2, $3)', [storeId, subdomain, 'active']);
  await admin.query(
    `INSERT INTO store_profile (store_id, name_ar, name_en, currency, locales, primary_locale)
     VALUES ($1, 'متجر القياس', 'Perf Shop', 'QAR', ARRAY['ar','en'], 'ar')`,
    [storeId],
  );
  await admin.query(`INSERT INTO theme_versions (store_id, id, parent_id, status, contract_version) VALUES ($1, $2, NULL, 'draft', 1)`, [storeId, versionId]);
  for (const [path, content] of Object.entries(await readBaseTheme())) {
    await admin.query(`INSERT INTO theme_files (store_id, version_id, path, content, size, sha256) VALUES ($1, $2, $3, $4, $5, $6)`, [
      storeId,
      versionId,
      path,
      content,
      Buffer.byteLength(content, 'utf8'),
      createHash('sha256').update(content, 'utf8').digest('hex'),
    ]);
  }
  await admin.query(`UPDATE theme_versions SET status = 'passed', gate_result = $3::jsonb WHERE store_id = $1 AND id = $2`, [storeId, versionId, JSON.stringify(GATE_PASSED)]);
  await admin.query(`UPDATE theme_versions SET status = 'published' WHERE store_id = $1 AND id = $2`, [storeId, versionId]);
  await seedCatalog(admin, storeId);
  // A store with 500 products has been vacuumed and analysed by the time anyone browses it (autovacuum does it within a minute).
  // Fresh rows have no statistics, no hint bits and no visibility map: queries on them cost four times as much, which is not the steady state.
  await admin.query('VACUUM (ANALYZE)');
  return { storeId, versionId };
}
