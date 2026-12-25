// Custom fields per category (spec 18.5): a definition belongs to a collection and has one of five types; a product's
// value is checked against its definition here, then written to the typed column of that type. Pure.
import { AppError } from '../../../kernel/errors.ts';

export const FIELD_TYPES = ['text', 'number', 'boolean', 'choice', 'date'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const MAX_DEFS_PER_COLLECTION = 40;
export const MAX_CHOICES = 50;

export interface FieldChoice {
  readonly value: string;
  readonly ar: string;
  readonly en: string;
}

export interface FieldDefInput {
  /** Lower-case letters, digits and underscores, starting with a letter: the name a theme reads it by. */
  readonly key: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly type: string;
  readonly choices?: readonly FieldChoice[] | undefined;
  readonly filterable?: boolean | undefined;
}

export interface FieldDef {
  readonly id: string;
  readonly collectionId: string;
  readonly key: string;
  readonly position: number;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly type: FieldType;
  readonly choices: readonly FieldChoice[];
  readonly filterable: boolean;
}

/** A value as the database keeps it: exactly one of the four is set, the one the type names. */
export interface StoredValue {
  readonly text?: string;
  readonly number?: string;
  readonly bool?: boolean;
  readonly date?: string;
}

export interface FieldValue {
  readonly defId: string;
  readonly key: string;
  readonly type: FieldType;
  /** text and choice: the text; number: a decimal text; boolean: true or false; date: YYYY-MM-DD. */
  readonly value: string | boolean;
}

const invalid = (code: string): AppError => new AppError('invalid', code);

export const isFieldType = (value: string): value is FieldType => FIELD_TYPES.some((t) => t === value);

const KEY = /^[a-z][a-z0-9_]{0,39}$/u;

export function checkDef(input: FieldDefInput): { readonly key: string; readonly nameAr: string; readonly nameEn: string; readonly type: FieldType; readonly choices: readonly FieldChoice[]; readonly filterable: boolean } {
  if (!KEY.test(input.key)) throw invalid('catalog.field_key_invalid');
  if ((input.nameAr.trim() === '' && input.nameEn.trim() === '') || input.nameAr.length > 100 || input.nameEn.length > 100) throw invalid('catalog.field_name_invalid');
  if (!isFieldType(input.type)) throw invalid('catalog.field_type_invalid');
  const choices = input.choices ?? [];
  if (input.type === 'choice') {
    if (choices.length === 0 || choices.length > MAX_CHOICES) throw invalid('catalog.field_choices_invalid');
    const seen = new Set<string>();
    for (const c of choices) {
      if (c.value.trim() === '' || c.value.length > 100 || c.ar.length > 100 || c.en.length > 100 || seen.has(c.value)) throw invalid('catalog.field_choices_invalid');
      seen.add(c.value);
    }
  } else if (choices.length > 0) {
    throw invalid('catalog.field_choices_invalid');
  }
  return { key: input.key, nameAr: input.nameAr.trim(), nameEn: input.nameEn.trim(), type: input.type, choices, filterable: input.filterable ?? false };
}

/** A value the merchant typed, as the column of the definition's type wants it; or the refusal. */
export function checkValue(def: Pick<FieldDef, 'type' | 'choices'>, raw: string | number | boolean): StoredValue {
  switch (def.type) {
    case 'text': {
      if (typeof raw !== 'string' || raw.length > 200) throw invalid('catalog.field_value_invalid');
      return { text: raw };
    }
    case 'choice': {
      if (typeof raw !== 'string' || !def.choices.some((c) => c.value === raw)) throw invalid('catalog.field_value_invalid');
      return { text: raw };
    }
    case 'number': {
      const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
      if (!/^-?\d{1,24}(?:\.\d{1,6})?$/u.test(text)) throw invalid('catalog.field_value_invalid');
      return { number: text };
    }
    case 'boolean': {
      if (typeof raw !== 'boolean') throw invalid('catalog.field_value_invalid');
      return { bool: raw };
    }
    case 'date': {
      const match = typeof raw === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/u.exec(raw) : null;
      const day = match === null ? undefined : new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
      if (typeof raw !== 'string' || day === undefined || day.toISOString().slice(0, 10) !== raw) throw invalid('catalog.field_value_invalid');
      return { date: raw };
    }
    default:
      return def.type satisfies never;
  }
}
