// Custom fields on Postgres (migration 0072): definitions per collection, and a product's typed values.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { FieldStore } from '../application/extras-ports.ts';
import { isFieldType, type FieldChoice, type FieldDef, type FieldValue } from '../domain/fields.ts';
import { isUuid } from '../domain/stock.ts';
import { AppError } from '../../../kernel/errors.ts';

interface DefRow {
  readonly id: string;
  readonly collection_id: string;
  readonly key: string;
  readonly position: number;
  readonly name_ar: string;
  readonly name_en: string;
  readonly type: string;
  readonly choices: unknown;
  readonly filterable: boolean;
}

interface ValueRow {
  readonly def_id: string;
  readonly key: string;
  readonly type: string;
  readonly value_text: string | null;
  readonly value_number: string | null;
  readonly value_bool: boolean | null;
  readonly value_date: string | null;
}

const DEF_COLUMNS = sql`id, collection_id, key, position, name_ar, name_en, type, choices, filterable`;

function choicesOf(raw: unknown): FieldChoice[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item: unknown) => {
    const text = (key: string): string => {
      const v: unknown = typeof item === 'object' && item !== null ? Reflect.get(item, key) : undefined;
      return typeof v === 'string' ? v : '';
    };
    return { value: text('value'), ar: text('ar'), en: text('en') };
  });
}

function defOf(row: DefRow): FieldDef {
  if (!isFieldType(row.type)) throw new AppError('internal', 'catalog.unreadable_row', { details: { what: 'field type' } });
  return {
    id: row.id,
    collectionId: row.collection_id,
    key: row.key,
    position: row.position,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    type: row.type,
    choices: choicesOf(row.choices),
    filterable: row.filterable,
  };
}

export function fieldMethods(tx: Tx, storeId: string): FieldStore {
  return {
    async fieldDefs(collectionId) {
      if (collectionId !== undefined && !isUuid(collectionId)) return [];
      const r = collectionId === undefined
        ? await sql<DefRow>`SELECT ${DEF_COLUMNS} FROM catalog_field_defs WHERE store_id = ${storeId} ORDER BY collection_id, position, key`.execute(tx)
        : await sql<DefRow>`SELECT ${DEF_COLUMNS} FROM catalog_field_defs WHERE store_id = ${storeId} AND collection_id = ${collectionId}::uuid ORDER BY position, key`.execute(tx);
      return r.rows.map(defOf);
    },

    async fieldDef(id) {
      if (!isUuid(id)) return undefined;
      const r = await sql<DefRow>`SELECT ${DEF_COLUMNS} FROM catalog_field_defs WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : defOf(row);
    },

    async insertFieldDef(def) {
      await sql`
        INSERT INTO catalog_field_defs (store_id, id, collection_id, key, position, name_ar, name_en, type, choices, filterable)
        VALUES (${storeId}, ${def.id}::uuid, ${def.collectionId}::uuid, ${def.key}, ${def.position}, ${def.nameAr}, ${def.nameEn}, ${def.type},
                ${JSON.stringify(def.choices)}::jsonb, ${def.filterable})`.execute(tx);
    },

    async updateFieldDef(id, patch) {
      const set = [
        ...(patch.nameAr === undefined ? [] : [sql`name_ar = ${patch.nameAr}`]),
        ...(patch.nameEn === undefined ? [] : [sql`name_en = ${patch.nameEn}`]),
        ...(patch.choices === undefined ? [] : [sql`choices = ${JSON.stringify(patch.choices)}::jsonb`]),
        ...(patch.filterable === undefined ? [] : [sql`filterable = ${patch.filterable}`]),
        ...(patch.position === undefined ? [] : [sql`position = ${patch.position}`]),
      ];
      if (set.length === 0) return;
      await sql`UPDATE catalog_field_defs SET ${sql.join(set)} WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
    },

    async deleteFieldDef(id) {
      await sql`DELETE FROM catalog_field_defs WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
    },

    async fieldValues(productId): Promise<readonly FieldValue[]> {
      if (!isUuid(productId)) return [];
      const r = await sql<ValueRow>`
        SELECT f.def_id, d.key, f.type, f.value_text, trim_scale(f.value_number)::text AS value_number, f.value_bool, to_char(f.value_date, 'YYYY-MM-DD') AS value_date
          FROM catalog_product_field_values f
          JOIN catalog_field_defs d ON d.store_id = f.store_id AND d.id = f.def_id
         WHERE f.store_id = ${storeId} AND f.product_id = ${productId}::uuid ORDER BY d.collection_id, d.position, d.key`.execute(tx);
      return r.rows.flatMap((row): FieldValue[] => {
        if (!isFieldType(row.type)) return [];
        const value = row.value_text ?? row.value_number ?? row.value_bool ?? row.value_date;
        return value === null ? [] : [{ defId: row.def_id, key: row.key, type: row.type, value }];
      });
    },

    async setFieldValue(productId, def, stored) {
      if (stored === null) {
        await sql`DELETE FROM catalog_product_field_values WHERE store_id = ${storeId} AND product_id = ${productId}::uuid AND def_id = ${def.id}::uuid`.execute(tx);
        return;
      }
      await sql`
        INSERT INTO catalog_product_field_values (store_id, product_id, def_id, type, value_text, value_number, value_bool, value_date)
        VALUES (${storeId}, ${productId}::uuid, ${def.id}::uuid, ${def.type}, ${stored.text ?? null}, ${stored.number ?? null}::numeric, ${stored.bool ?? null}::boolean, ${stored.date ?? null}::date)
        ON CONFLICT (store_id, product_id, def_id) DO UPDATE
          SET value_text = EXCLUDED.value_text, value_number = EXCLUDED.value_number, value_bool = EXCLUDED.value_bool, value_date = EXCLUDED.value_date`.execute(tx);
    },
  };
}
