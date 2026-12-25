// Add-ons on Postgres (migration 0070). A product's groups are rewritten whole: the groups and options a merchant keeps
// are written again under the SAME ids, so a cart that holds an option id still finds it. Nothing references an option by
// a foreign key (a cart keeps an array of ids, an order keeps a copy), so deleting and inserting the rows loses nothing.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { AddonGroup } from '../domain/addons.ts';
import type { AddonStore } from '../application/extras-ports.ts';
import { isUuid } from '../domain/stock.ts';

interface GroupRow {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly min_choices: number;
  readonly max_choices: number;
  readonly required: boolean;
}

interface OptionRow {
  readonly id: string;
  readonly group_id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly price_delta_amount: string;
}

export function addonMethods(tx: Tx, storeId: string): AddonStore {
  return {
    async addonGroups(productId): Promise<readonly AddonGroup[]> {
      if (!isUuid(productId)) return [];
      const groups = await sql<GroupRow>`
        SELECT id, name_ar, name_en, min_choices, max_choices, required FROM catalog_addon_groups
         WHERE store_id = ${storeId} AND product_id = ${productId}::uuid ORDER BY position`.execute(tx);
      const options = await sql<OptionRow>`
        SELECT id, group_id, name_ar, name_en, price_delta_amount::text AS price_delta_amount FROM catalog_addon_options
         WHERE store_id = ${storeId} AND product_id = ${productId}::uuid ORDER BY position`.execute(tx);
      const byGroup = Map.groupBy(options.rows, (o) => o.group_id);
      return groups.rows.map((g) => ({
        id: g.id,
        nameAr: g.name_ar,
        nameEn: g.name_en,
        minChoices: g.min_choices,
        maxChoices: g.max_choices,
        required: g.required,
        options: (byGroup.get(g.id) ?? []).map((o) => ({ id: o.id, nameAr: o.name_ar, nameEn: o.name_en, priceDeltaMinor: o.price_delta_amount })),
      }));
    },

    async replaceAddons(productId, groups) {
      await sql`DELETE FROM catalog_addon_groups WHERE store_id = ${storeId} AND product_id = ${productId}::uuid`.execute(tx);
      if (groups.length === 0) return;
      const wire = JSON.stringify(groups.map((g) => ({
        id: g.id,
        nameAr: g.nameAr,
        nameEn: g.nameEn,
        min: g.minChoices,
        max: g.maxChoices,
        options: g.options.map((o) => ({ id: o.id, nameAr: o.nameAr, nameEn: o.nameEn, delta: o.priceDeltaMinor.toString() })),
      })));
      await sql`
        INSERT INTO catalog_addon_groups (store_id, id, product_id, position, name_ar, name_en, min_choices, max_choices)
        SELECT ${storeId}, (t.g->>'id')::uuid, ${productId}::uuid, (t.n - 1)::smallint, t.g->>'nameAr', t.g->>'nameEn', (t.g->>'min')::smallint, (t.g->>'max')::smallint
          FROM jsonb_array_elements(${wire}::jsonb) WITH ORDINALITY AS t (g, n)`.execute(tx);
      await sql`
        INSERT INTO catalog_addon_options (store_id, id, group_id, product_id, position, name_ar, name_en, price_delta_amount)
        SELECT ${storeId}, (o.o->>'id')::uuid, (t.g->>'id')::uuid, ${productId}::uuid, (o.n - 1)::smallint, o.o->>'nameAr', o.o->>'nameEn', (o.o->>'delta')::bigint
          FROM jsonb_array_elements(${wire}::jsonb) AS t (g),
               LATERAL jsonb_array_elements(t.g->'options') WITH ORDINALITY AS o (o, n)`.execute(tx);
    },
  };
}
