// What the panel needs to draw the edit form of a content type (CNT-1, spec
// 9.4: "the form is generated from the type; no code per type"): the visible
// fields in order, each with its labels, its input widget and its validation.
// The panel renders from this and nothing else. Hidden fields are left out.
// Pure.
import { LIMITS, type FieldDef, type FieldType, type ItemType } from './field-defs.ts';

export type Widget = 'text' | 'textarea' | 'rich_text' | 'number' | 'money' | 'checkbox' | 'date' | 'url' | 'image' | 'product_picker' | 'collection_picker' | 'entry_picker' | 'list';

export interface Validation {
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly schemes?: readonly string[];
  readonly maxItems?: number;
  readonly refersTo?: 'product' | 'collection' | 'entry';
  /** For a reference to an entry: the handle of the content type whose entries it may point at. */
  readonly refType?: string;
  readonly bilingual?: boolean;
}

export interface FormField {
  readonly key: string;
  readonly type: FieldType;
  readonly widget: Widget;
  readonly label: { readonly ar: string; readonly en: string };
  readonly required: boolean;
  readonly validation: Validation;
  /** For a list: how each item is drawn and checked. */
  readonly item?: { readonly type: ItemType; readonly widget: Widget; readonly validation: Validation };
}

export interface FormDescription {
  readonly handle: string;
  readonly name: { readonly ar: string; readonly en: string };
  readonly fields: readonly FormField[];
}

const WIDGET: Readonly<Record<FieldType, Widget>> = {
  text: 'text',
  rich_text: 'rich_text',
  number: 'number',
  money: 'money',
  boolean: 'checkbox',
  date: 'date',
  image: 'image',
  url: 'url',
  product_ref: 'product_picker',
  collection_ref: 'collection_picker',
  entry_ref: 'entry_picker',
  list: 'list',
};

/** What the panel checks before it sends a value of each type. */
const VALIDATION: Readonly<Record<ItemType, Validation>> = {
  text: { maxLength: 500, bilingual: true },
  rich_text: { maxLength: 20_000, bilingual: true },
  number: {},
  money: { pattern: '^[0-9]{1,18}$' },
  boolean: {},
  date: { pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' },
  url: { maxLength: 2000, schemes: ['http', 'https'] },
  image: { maxLength: 2000, schemes: ['http', 'https'] },
  product_ref: { refersTo: 'product' },
  collection_ref: { refersTo: 'collection' },
  entry_ref: { refersTo: 'entry' },
};

/** What a reference of this type is checked against, with the type it points at when it is an entry. */
function validationOf(type: ItemType, def: FieldDef): Validation {
  const rule = VALIDATION[type];
  return type === 'entry_ref' && def.refType !== undefined ? { ...rule, refType: def.refType } : rule;
}

function fieldOf(def: FieldDef): FormField {
  const base = { key: def.key, type: def.type, widget: WIDGET[def.type], label: { ar: def.labelAr, en: def.labelEn }, required: def.required };
  if (def.type === 'list' && def.itemType !== undefined) {
    return {
      ...base,
      validation: { maxItems: LIMITS.listItems },
      item: { type: def.itemType, widget: WIDGET[def.itemType], validation: validationOf(def.itemType, def) },
    };
  }
  return { ...base, validation: def.type === 'list' ? {} : validationOf(def.type, def) };
}

export function describeForm(type: { readonly handle: string; readonly nameAr: string; readonly nameEn: string; readonly fields: readonly FieldDef[] }): FormDescription {
  return {
    handle: type.handle,
    name: { ar: type.nameAr, en: type.nameEn },
    fields: type.fields.filter((f) => !f.hidden).map(fieldOf),
  };
}
