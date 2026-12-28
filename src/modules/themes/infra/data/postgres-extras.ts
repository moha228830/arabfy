// The catalog of spec 18.5 as a theme reads it: a product's add-on groups and custom fields, a collection's parent, children and
// filters, and the filter itself as SQL. Read from the same views as the rest (pub_catalog_* in a store, prev_catalog_* in a preview),
// so a draft, an unpublished or an unscheduled product shows none of it. The cost of a variant is in none of these views.
import type { Locale } from '../../domain/contract.ts';
import type { AddonGroupView, AttributeView, CollectionLink, FilterView } from '../../domain/storefront-data.ts';
import { pickText } from './locale-text.ts';
import type { RenderSession } from './render-session.ts';
import type { DataViews } from './views.ts';

type FieldType = AttributeView['type'];

interface Choice {
  readonly value: string;
  readonly ar: string;
  readonly en: string;
}

interface AddonRow {
  readonly product_id: string;
  readonly group_id: string;
  readonly group_ar: string;
  readonly group_en: string;
  readonly min_choices: number;
  readonly max_choices: number;
  readonly required: boolean;
  readonly option_id: string | null;
  readonly option_ar: string | null;
  readonly option_en: string | null;
  readonly delta: string | null;
  readonly currency: string;
}

interface ValueRow {
  readonly product_id: string;
  readonly key: string;
  readonly type: FieldType;
  readonly name_ar: string;
  readonly name_en: string;
  readonly choices: unknown;
  readonly value_text: string | null;
  readonly value_number: string | null;
  readonly value_bool: boolean | null;
  readonly value_date: string | null;
}

interface DefRow {
  readonly id: string;
  readonly key: string;
  readonly type: FieldType;
  readonly name_ar: string;
  readonly name_en: string;
  readonly choices: unknown;
}

interface LinkRow {
  readonly parent_id: string;
  readonly handle: string;
  readonly title_ar: string;
  readonly title_en: string;
}

/** The most filters one request may carry, whatever it sends. */
export const MAX_FILTERS = 8;
const NUMBER = /^-?\d{1,18}(?:\.\d{1,6})?$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

export interface Extras {
  /** The average and count of approved reviews, of the products that have any (spec 18.15). */
  addonGroups(productIds: readonly string[]): Promise<Map<string, AddonGroupView[]>>;
  attributes(productIds: readonly string[]): Promise<Map<string, AttributeView[]>>;
  parents(parentIds: readonly string[]): Promise<Map<string, CollectionLink>>;
  children(collectionIds: readonly string[]): Promise<Map<string, CollectionLink[]>>;
  filters(collectionId: string): Promise<FilterView[]>;
  /** The conditions a request's filters add to a list of the collection `handle` (over `cp.product_id`), with the values they bind after `first`. */
  filterConditions(handle: string, filters: Readonly<Record<string, string>>, first: number): Promise<{ readonly sql: string; readonly values: readonly unknown[] }>;
}

function choicesOf(raw: unknown): Choice[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item: unknown) => {
    const text = (key: string): string => {
      const v: unknown = typeof item === 'object' && item !== null ? Reflect.get(item, key) : undefined;
      return typeof v === 'string' ? v : '';
    };
    return { value: text('value'), ar: text('ar'), en: text('en') };
  });
}

/** `12.500000` is printed as `12.5`, `3.000000` as `3`. */
function plainNumber(text: string): string {
  return text.includes('.') ? text.replace(/\.?0+$/u, '') : text;
}

const YES_NO: Readonly<Record<Locale, readonly [string, string]>> = { ar: ['نعم', 'لا'], en: ['Yes', 'No'] };

function attributeOf(row: ValueRow, locale: Locale): AttributeView | undefined {
  const name = pickText(locale, row.name_ar, row.name_en);
  if (row.type === 'boolean') {
    if (row.value_bool === null) return undefined;
    return { key: row.key, name, type: row.type, value: YES_NO[locale][row.value_bool ? 0 : 1], raw: String(row.value_bool) };
  }
  if (row.type === 'number') return row.value_number === null ? undefined : { key: row.key, name, type: row.type, value: plainNumber(row.value_number), raw: plainNumber(row.value_number) };
  if (row.type === 'date') return row.value_date === null ? undefined : { key: row.key, name, type: row.type, value: row.value_date, raw: row.value_date };
  if (row.value_text === null) return undefined;
  if (row.type === 'choice') {
    const picked = choicesOf(row.choices).find((c) => c.value === row.value_text);
    return { key: row.key, name, type: row.type, value: picked === undefined ? row.value_text : pickText(locale, picked.ar, picked.en), raw: row.value_text };
  }
  return { key: row.key, name, type: row.type, value: row.value_text, raw: row.value_text };
}

export function createExtras(session: RenderSession, locale: Locale, views: DataViews): Extras {
  return {

    async addonGroups(productIds) {
      const out = new Map<string, AddonGroupView[]>();
      if (productIds.length === 0) return out;
      const r = await session.query<AddonRow>(
        `SELECT g.product_id, g.id AS group_id, g.name_ar AS group_ar, g.name_en AS group_en, g.min_choices, g.max_choices, g.required,
                o.id AS option_id, o.name_ar AS option_ar, o.name_en AS option_en, o.price_delta_amount::text AS delta, g.currency
           FROM ${views.addonGroups} g
           LEFT JOIN ${views.addonOptions} o ON o.group_id = g.id
          WHERE g.product_id = ANY($1::uuid[])
          ORDER BY g.product_id, g.position, g.id, o.position, o.id`,
        [productIds],
      );
      const groups = new Map<string, { view: Omit<AddonGroupView, 'options'>; productId: string; options: AddonGroupView['options'][number][] }>();
      for (const row of r.rows) {
        const group = groups.get(row.group_id) ?? {
          productId: row.product_id,
          view: { id: row.group_id, name: pickText(locale, row.group_ar, row.group_en), min: row.min_choices, max: row.max_choices, required: row.required },
          options: [],
        };
        groups.set(row.group_id, group);
        if (row.option_id !== null) group.options.push({ id: row.option_id, name: pickText(locale, row.option_ar, row.option_en), price: { amount: row.delta ?? '0', currency: row.currency } });
      }
      for (const g of groups.values()) out.set(g.productId, [...(out.get(g.productId) ?? []), { ...g.view, options: g.options }]);
      return out;
    },

    async attributes(productIds) {
      const out = new Map<string, AttributeView[]>();
      if (productIds.length === 0) return out;
      const r = await session.query<ValueRow>(
        `SELECT v.product_id, v.key, v.type, d.name_ar, d.name_en, d.choices, v.value_text, v.value_number::text AS value_number, v.value_bool, v.value_date::text AS value_date
           FROM ${views.fieldValues} v JOIN ${views.fieldDefs} d ON d.id = v.def_id
          WHERE v.product_id = ANY($1::uuid[])
          ORDER BY d.position, d.key`,
        [productIds],
      );
      for (const row of r.rows) {
        const attribute = attributeOf(row, locale);
        if (attribute !== undefined) out.set(row.product_id, [...(out.get(row.product_id) ?? []), attribute]);
      }
      return out;
    },

    async parents(parentIds) {
      const out = new Map<string, CollectionLink>();
      if (parentIds.length === 0) return out;
      const r = await session.query<{ id: string; handle: string; title_ar: string; title_en: string }>(`SELECT id, handle, title_ar, title_en FROM ${views.collections} WHERE id = ANY($1::uuid[])`, [parentIds]);
      for (const row of r.rows) out.set(row.id, { handle: row.handle, title: pickText(locale, row.title_ar, row.title_en) });
      return out;
    },

    async children(collectionIds) {
      const out = new Map<string, CollectionLink[]>();
      if (collectionIds.length === 0) return out;
      const r = await session.query<LinkRow>(
        `SELECT parent_id, handle, title_ar, title_en FROM ${views.collections} WHERE parent_id = ANY($1::uuid[]) ORDER BY position, created_at, id`,
        [collectionIds],
      );
      for (const row of r.rows) out.set(row.parent_id, [...(out.get(row.parent_id) ?? []), { handle: row.handle, title: pickText(locale, row.title_ar, row.title_en) }]);
      return out;
    },

    async filters(collectionId) {
      const r = await session.query<DefRow>(
        `SELECT id, key, type, name_ar, name_en, choices FROM ${views.fieldDefs} WHERE collection_id = $1::uuid AND filterable ORDER BY position, key`,
        [collectionId],
      );
      return r.rows.map((d) => ({
        key: d.key,
        name: pickText(locale, d.name_ar, d.name_en),
        type: d.type,
        options: d.type === 'choice' ? choicesOf(d.choices).map((c) => ({ value: c.value, label: pickText(locale, c.ar, c.en) })) : d.type === 'boolean' ? [{ value: 'true', label: YES_NO[locale][0] }, { value: 'false', label: YES_NO[locale][1] }] : [],
      }));
    },

    async filterConditions(handle, filters, first) {
      const entries = Object.entries(filters).slice(0, MAX_FILTERS);
      if (entries.length === 0) return { sql: '', values: [] };
      const defs = await session.query<DefRow>(
        `SELECT d.id, d.key, d.type, d.name_ar, d.name_en, d.choices FROM ${views.fieldDefs} d JOIN ${views.collections} c ON c.id = d.collection_id WHERE c.handle = $1 AND d.filterable`,
        [handle],
      );
      const byKey = new Map(defs.rows.map((d) => [d.key, d]));
      const values: unknown[] = [];
      const clauses: string[] = [];
      const bind = (value: unknown): string => {
        values.push(value);
        return `$${first + values.length - 1}`;
      };
      for (const [name, value] of entries) {
        const range = /\.(min|max)$/u.exec(name);
        const def = byKey.get(range === null ? name : name.slice(0, name.length - 4));
        if (def === undefined) continue;
        const compare = `fv.def_id = ${bind(def.id)}::uuid AND `;
        if ((def.type === 'text' || def.type === 'choice') && range === null) clauses.push(`${compare}fv.value_text = ${bind(value)}`);
        else if (def.type === 'number' && NUMBER.test(value)) clauses.push(`${compare}fv.value_number ${range === null ? '=' : range[1] === 'min' ? '>=' : '<='} ${bind(value)}::numeric`);
        else if (def.type === 'date' && DATE.test(value)) clauses.push(`${compare}fv.value_date ${range === null ? '=' : range[1] === 'min' ? '>=' : '<='} ${bind(value)}::date`);
        else if (def.type === 'boolean' && range === null && (value === 'true' || value === 'false')) clauses.push(`${compare}fv.value_bool = ${bind(value === 'true')}`);
      }
      // Every filter must hold: a product needs a value that passes each, so each is its own EXISTS.
      return { sql: clauses.map((c) => ` AND EXISTS (SELECT 1 FROM ${views.fieldValues} fv WHERE fv.product_id = cp.product_id AND ${c})`).join(''), values };
    },
  };
}
