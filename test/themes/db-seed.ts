// Seeds for the themes database tests. Everything goes in through the
// superuser pool (it bypasses row level security, so a test can plant rows for
// any store), except `asStore`, which behaves like a careless arabfy_app caller.
import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { GATE_CHECKS, type GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import { newId } from '../../src/kernel/ids.ts';
import { insertStore } from '../support/tenant-tables.ts';
import type { TestDatabase } from '../support/test-database.ts';

export const GATE_PASSED: GateResult = {
  passed: true,
  contractVersion: 1,
  checks: GATE_CHECKS.map((id) => ({ id, outcome: 'pass', problems: [], ms: 1 })),
  ms: 11,
};

export const GATE_FAILED: GateResult = {
  passed: false,
  contractVersion: 1,
  checks: GATE_CHECKS.map((id) => ({
    id,
    outcome: id === 'b3' ? 'fail' : 'pass',
    problems: id === 'b3' ? [{ code: 'b3.tag_not_allowed', file: 'layout/theme.liquid', message: { ar: 'x', en: 'x' } }] : [],
    ms: 1,
  })),
  ms: 11,
};

export interface SeededStore {
  readonly id: string;
  readonly subdomain: string;
}

export interface ProfileOptions {
  readonly nameAr?: string;
  readonly nameEn?: string;
  readonly currency?: string;
  readonly locales?: readonly string[];
  readonly primaryLocale?: string;
  readonly email?: string | null;
  readonly phone?: string | null;
  readonly whatsapp?: string | null;
}

export async function seedStore(td: TestDatabase, subdomain: string, profile: ProfileOptions = {}): Promise<SeededStore> {
  const id = await insertStore(td, subdomain);
  await td.admin.query(
    `INSERT INTO store_profile (store_id, name_ar, name_en, currency, locales, primary_locale, email, phone, whatsapp)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      profile.nameAr ?? `متجر ${subdomain}`,
      profile.nameEn ?? `Shop ${subdomain}`,
      profile.currency ?? 'KWD',
      profile.locales ?? ['ar', 'en'],
      profile.primaryLocale ?? 'ar',
      profile.email ?? null,
      profile.phone ?? null,
      profile.whatsapp ?? null,
    ],
  );
  return { id, subdomain };
}

export interface VariantSeed {
  readonly price?: number;
  readonly compareAt?: number | null;
  readonly sku?: string | null;
  /** null = not tracked. */
  readonly available?: number | null;
  readonly titleAr?: string;
  readonly titleEn?: string;
  readonly optionsAr?: readonly string[];
  readonly optionsEn?: readonly string[];
}

export interface ProductSeed {
  readonly handle: string;
  readonly status?: 'draft' | 'active' | 'archived';
  readonly titleAr?: string;
  readonly titleEn?: string;
  readonly descriptionAr?: string;
  readonly descriptionEn?: string;
  readonly seoTitleAr?: string;
  readonly seoTitleEn?: string;
  readonly seoDescriptionAr?: string;
  readonly seoDescriptionEn?: string;
  readonly optionNamesAr?: readonly string[];
  readonly optionNamesEn?: readonly string[];
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly createdAt?: string;
  /** The build job that made the row: what an AI-made row carries (migration 0020). The trigger only lets it be born a draft. */
  readonly createdByJob?: string;
  readonly variants?: readonly VariantSeed[];
  readonly images?: readonly { readonly src: string; readonly altAr?: string; readonly altEn?: string }[];
}

export interface SeededProduct {
  readonly id: string;
  readonly variantIds: readonly string[];
}

export async function seedProduct(td: TestDatabase, storeId: string, seed: ProductSeed): Promise<SeededProduct> {
  const id = newId();
  await td.admin.query(
    `INSERT INTO catalog_products
       (store_id, id, handle, status, title_ar, title_en, description_ar, description_en,
        option_names_ar, option_names_en, fields, created_at,
        seo_title_ar, seo_title_en, seo_description_ar, seo_description_en, created_by_job)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, COALESCE($12::timestamptz, now()), $13, $14, $15, $16, $17)`,
    [
      storeId,
      id,
      seed.handle,
      seed.status ?? 'active',
      seed.titleAr ?? `منتج ${seed.handle}`,
      seed.titleEn ?? `Product ${seed.handle}`,
      seed.descriptionAr ?? '',
      seed.descriptionEn ?? '',
      seed.optionNamesAr ?? [],
      seed.optionNamesEn ?? [],
      JSON.stringify(seed.fields ?? {}),
      seed.createdAt ?? null,
      seed.seoTitleAr ?? '',
      seed.seoTitleEn ?? '',
      seed.seoDescriptionAr ?? '',
      seed.seoDescriptionEn ?? '',
      seed.createdByJob ?? null,
    ],
  );
  const variantIds: string[] = [];
  const variants = seed.variants ?? [{}];
  for (const [index, v] of variants.entries()) {
    const variantId = newId();
    variantIds.push(variantId);
    await td.admin.query(
      `INSERT INTO catalog_variants
         (store_id, id, product_id, position, title_ar, title_en, option_values_ar, option_values_en,
          price_amount, compare_at_amount, sku, available)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        storeId,
        variantId,
        id,
        index,
        v.titleAr ?? '',
        v.titleEn ?? '',
        v.optionsAr ?? [],
        v.optionsEn ?? [],
        v.price ?? 1500,
        v.compareAt ?? null,
        v.sku ?? null,
        v.available === undefined ? 5 : v.available,
      ],
    );
  }
  for (const [index, image] of (seed.images ?? []).entries()) {
    await td.admin.query(
      `INSERT INTO catalog_product_images (store_id, id, product_id, position, src, alt_ar, alt_en, width, height)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 800, 600)`,
      [storeId, newId(), id, index, image.src, image.altAr ?? '', image.altEn ?? ''],
    );
  }
  return { id, variantIds };
}

export interface CollectionSeed {
  readonly handle: string;
  readonly status?: 'draft' | 'active' | 'archived';
  readonly position?: number;
  readonly titleAr?: string;
  readonly titleEn?: string;
  readonly image?: string;
  readonly createdByJob?: string;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly productIds?: readonly string[];
}

export async function seedCollection(td: TestDatabase, storeId: string, seed: CollectionSeed): Promise<string> {
  const id = newId();
  await td.admin.query(
    `INSERT INTO catalog_collections
       (store_id, id, handle, status, position, title_ar, title_en, image_src, image_alt_ar, image_alt_en,
        image_width, image_height, fields, created_by_job)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      storeId,
      id,
      seed.handle,
      seed.status ?? 'active',
      seed.position ?? 0,
      seed.titleAr ?? `تصنيف ${seed.handle}`,
      seed.titleEn ?? `Collection ${seed.handle}`,
      seed.image ?? null,
      seed.image === undefined ? null : 'صورة',
      seed.image === undefined ? null : 'image',
      seed.image === undefined ? null : 400,
      seed.image === undefined ? null : 300,
      JSON.stringify(seed.fields ?? {}),
      seed.createdByJob ?? null,
    ],
  );
  for (const [index, productId] of (seed.productIds ?? []).entries()) {
    await td.admin.query(
      `INSERT INTO catalog_collection_products (store_id, collection_id, product_id, position) VALUES ($1, $2, $3, $4)`,
      [storeId, id, productId, index],
    );
  }
  return id;
}

export async function seedContentType(td: TestDatabase, storeId: string, handle: string): Promise<string> {
  const id = newId();
  await td.admin.query(
    `INSERT INTO content_types (store_id, id, handle, name_ar, name_en) VALUES ($1, $2, $3, $4, $5)`,
    [storeId, id, handle, `نوع ${handle}`, `Type ${handle}`],
  );
  return id;
}

export async function seedEntry(
  td: TestDatabase,
  storeId: string,
  typeId: string,
  values: Readonly<Record<string, unknown>>,
  options: { readonly status?: 'draft' | 'active' | 'archived'; readonly position?: number } = {},
): Promise<string> {
  const id = newId();
  await td.admin.query(
    `INSERT INTO content_entries (store_id, id, type_id, status, position, field_values) VALUES ($1, $2, $3, $4, $5, $6)`,
    [storeId, id, typeId, options.status ?? 'active', options.position ?? 0, JSON.stringify(values)],
  );
  return id;
}

export async function seedPage(
  td: TestDatabase,
  storeId: string,
  seed: { readonly handle: string; readonly status?: 'draft' | 'active' | 'archived'; readonly template?: string; readonly createdByJob?: string },
): Promise<string> {
  const id = newId();
  await td.admin.query(
    `INSERT INTO content_pages (store_id, id, handle, status, title_ar, title_en, body_ar, body_en, template, created_by_job)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, 'page'), $10)`,
    [storeId, id, seed.handle, seed.status ?? 'active', `صفحة ${seed.handle}`, `Page ${seed.handle}`, 'نص', 'body', seed.template ?? null, seed.createdByJob ?? null],
  );
  return id;
}

/** A build job row, so rows can carry its id as the AI's marker. Nothing here runs a job. */
export async function seedBuildJob(td: TestDatabase, storeId: string): Promise<string> {
  const id = newId();
  await td.admin.query(
    `INSERT INTO build_jobs (store_id, id, account_id, kind, request, created_at, state_since) VALUES ($1, $2, $3, 'build', 'x', now(), now())`,
    [storeId, id, newId()],
  );
  return id;
}

export type VersionFinal = 'draft' | 'passed' | 'failed' | 'published' | 'superseded';

export interface VersionSeed {
  readonly parentId?: string;
  readonly final?: VersionFinal;
  readonly files?: Readonly<Record<string, string>>;
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export async function insertFile(td: TestDatabase, storeId: string, versionId: string, path: string, content: string): Promise<void> {
  await td.admin.query(
    `INSERT INTO theme_files (store_id, version_id, path, content, size, sha256) VALUES ($1, $2, $3, $4, $5, $6)`,
    [storeId, versionId, path, content, Buffer.byteLength(content, 'utf8'), sha256Hex(content)],
  );
}

/** Creates a version and walks it along the allowed transitions to `final`. */
export async function seedVersion(td: TestDatabase, storeId: string, seed: VersionSeed = {}): Promise<string> {
  const id = newId();
  await td.admin.query(
    `INSERT INTO theme_versions (store_id, id, parent_id, status, contract_version) VALUES ($1, $2, $3, 'draft', 1)`,
    [storeId, id, seed.parentId ?? null],
  );
  for (const [path, content] of Object.entries(seed.files ?? { 'layout/theme.liquid': '{{ content_for_layout }}' })) {
    await insertFile(td, storeId, id, path, content);
  }
  const steps: Record<VersionFinal, readonly (readonly [string, GateResult | null])[]> = {
    draft: [],
    failed: [['failed', GATE_FAILED]],
    passed: [['passed', GATE_PASSED]],
    published: [['passed', GATE_PASSED], ['published', null]],
    superseded: [['passed', GATE_PASSED], ['published', null], ['superseded', null]],
  };
  for (const [status, gate] of steps[seed.final ?? 'draft']) {
    await td.admin.query(
      `UPDATE theme_versions SET status = $3, gate_result = COALESCE($4::jsonb, gate_result) WHERE store_id = $1 AND id = $2`,
      [storeId, id, status, gate === null ? null : JSON.stringify(gate)],
    );
  }
  return id;
}

export async function statusOf(td: TestDatabase, storeId: string, versionId: string): Promise<string | undefined> {
  const r = await td.admin.query<{ status: string }>('SELECT status FROM theme_versions WHERE store_id = $1 AND id = $2', [
    storeId,
    versionId,
  ]);
  return r.rows[0]?.status;
}

/** Runs `fn` in one transaction on a pool connection with app.store_id set, like withStore. */
export async function asStore<T>(pool: pg.Pool, storeId: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.store_id', $1, true)", [storeId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export function uuid(): string {
  return randomUUID();
}
