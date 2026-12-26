// Shared by the m22 theme tests (spec 18.5): the catalog's new columns and tables, written the way the catalog writes
// them, on top of the products db-seed.ts makes.
import { randomUUID } from 'node:crypto';
import type { TestDatabase } from '../support/test-database.ts';

export interface SeededGroup {
  readonly id: string;
  readonly optionIds: readonly string[];
}

export interface GroupSeed {
  readonly nameEn: string;
  readonly nameAr?: string;
  readonly min: number;
  readonly max: number;
  readonly options: readonly { readonly nameEn: string; readonly nameAr?: string; readonly deltaMinor: number }[];
}

export async function addGroups(td: TestDatabase, storeId: string, productId: string, groups: readonly GroupSeed[]): Promise<readonly SeededGroup[]> {
  const out: SeededGroup[] = [];
  for (const [position, group] of groups.entries()) {
    const id = randomUUID();
    await td.admin.query(
      `INSERT INTO catalog_addon_groups (store_id, id, product_id, position, name_ar, name_en, min_choices, max_choices) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [storeId, id, productId, position, group.nameAr ?? group.nameEn, group.nameEn, group.min, group.max],
    );
    const optionIds: string[] = [];
    for (const [index, option] of group.options.entries()) {
      const optionId = randomUUID();
      optionIds.push(optionId);
      await td.admin.query(
        `INSERT INTO catalog_addon_options (store_id, id, group_id, product_id, position, name_ar, name_en, price_delta_amount) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [storeId, optionId, id, productId, index, option.nameAr ?? option.nameEn, option.nameEn, option.deltaMinor],
      );
    }
    out.push({ id, optionIds });
  }
  return out;
}

export interface ProductExtras {
  readonly brand?: string;
  readonly tags?: readonly string[];
  readonly preorder?: boolean;
  readonly preorderExpectedOn?: string;
  readonly soldByWeight?: boolean;
  readonly unitEn?: string;
  readonly unitAr?: string;
  readonly quantityStep?: number;
  readonly minQuantity?: number;
  readonly maxQuantity?: number;
}

const COLUMNS: Readonly<Record<keyof ProductExtras, string>> = {
  brand: 'brand',
  tags: 'tags',
  preorder: 'preorder',
  preorderExpectedOn: 'preorder_expected_on',
  soldByWeight: 'sold_by_weight',
  unitEn: 'unit_en',
  unitAr: 'unit_ar',
  quantityStep: 'quantity_step',
  minQuantity: 'min_quantity',
  maxQuantity: 'max_quantity',
};

const KEYS: readonly (keyof ProductExtras)[] = ['brand', 'tags', 'preorder', 'preorderExpectedOn', 'soldByWeight', 'unitEn', 'unitAr', 'quantityStep', 'minQuantity', 'maxQuantity'];

/** Sets the new product columns in one statement (the rule constraints still apply, so a test sets a valid whole). */
export async function setExtras(td: TestDatabase, productId: string, extras: ProductExtras): Promise<void> {
  const given = KEYS.filter((key) => extras[key] !== undefined);
  if (given.length === 0) return;
  const sets = given.map((key, i) => `${COLUMNS[key]} = $${String(i + 2)}`).join(', ');
  await td.admin.query(`UPDATE catalog_products SET ${sets} WHERE id = $1`, [productId, ...given.map((key) => extras[key])]);
}

export async function setCost(td: TestDatabase, variantId: string, costMinor: number): Promise<void> {
  await td.admin.query('UPDATE catalog_variants SET cost_amount = $2 WHERE id = $1', [variantId, costMinor]);
}

export interface FieldDefSeed {
  readonly key: string;
  readonly type: 'text' | 'number' | 'boolean' | 'choice' | 'date';
  readonly nameEn: string;
  readonly nameAr?: string;
  readonly filterable?: boolean;
  readonly choices?: readonly { readonly value: string; readonly ar: string; readonly en: string }[];
}

export async function addFieldDef(td: TestDatabase, storeId: string, collectionId: string, position: number, def: FieldDefSeed): Promise<string> {
  const id = randomUUID();
  await td.admin.query(
    `INSERT INTO catalog_field_defs (store_id, id, collection_id, key, position, name_ar, name_en, type, choices, filterable) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
    [storeId, id, collectionId, def.key, position, def.nameAr ?? def.nameEn, def.nameEn, def.type, JSON.stringify(def.choices ?? []), def.filterable ?? false],
  );
  return id;
}

export async function setValue(td: TestDatabase, storeId: string, productId: string, defId: string, type: FieldDefSeed['type'], value: string | number | boolean): Promise<void> {
  const column = type === 'number' ? 'value_number' : type === 'boolean' ? 'value_bool' : type === 'date' ? 'value_date' : 'value_text';
  await td.admin.query(
    `INSERT INTO catalog_product_field_values (store_id, product_id, def_id, type, ${column}) VALUES ($1, $2, $3, $4, $5)`,
    [storeId, productId, defId, type, value],
  );
}
