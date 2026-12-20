// The schema of a content type (spec 9.4): its handle and the list of typed
// field definitions. The admin form, the validation of every entry and the
// storefront reader all work from this one shape, so no code is written per
// type. Pure: it throws AppError('invalid') with a stable code and the reason.
import { AppError } from '../../../kernel/errors.ts';

export const FIELD_TYPES = [
  'text',
  'rich_text',
  'number',
  'money',
  'boolean',
  'date',
  'image',
  'url',
  'product_ref',
  'collection_ref',
  'entry_ref',
  'list',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** What a list may hold: any field type but a list. */
export const ITEM_TYPES = FIELD_TYPES.filter((t): t is Exclude<FieldType, 'list'> => t !== 'list');
export type ItemType = (typeof ITEM_TYPES)[number];

export const LIMITS = {
  typesPerStore: 50,
  fieldsPerType: 40,
  entriesPerType: 2000,
  listItems: 50,
  pageSize: 100,
} as const;

export interface FieldDef {
  readonly key: string;
  readonly type: FieldType;
  /** Present exactly when `type` is `list`. */
  readonly itemType?: ItemType;
  /** The handle of the content type an entry reference points at; present exactly when the field (or a list's item) is `entry_ref`. */
  readonly refType?: string;
  readonly labelAr: string;
  readonly labelEn: string;
  readonly required: boolean;
  /** A hidden field leaves the forms and stays readable (spec 9.4). */
  readonly hidden: boolean;
}

const HANDLE = /^[a-z][a-z0-9_]{0,62}$/u;
const KEY = /^[a-z][a-z0-9_]{0,39}$/u;
const LABEL_MAX = 100;
const NAME_MAX = 100;

export function isFieldType(value: unknown): value is FieldType {
  return typeof value === 'string' && FIELD_TYPES.some((t) => t === value);
}

export function isItemType(value: unknown): value is ItemType {
  return typeof value === 'string' && ITEM_TYPES.some((t) => t === value);
}

function bad(reason: string, details: Readonly<Record<string, unknown>> = {}): AppError {
  return new AppError('invalid', 'content.fields_invalid', { details: { reason, ...details } });
}

export function checkHandle(handle: string): string {
  if (!HANDLE.test(handle)) throw new AppError('invalid', 'content.handle_invalid');
  return handle;
}

export function checkName(nameAr: string, nameEn: string): void {
  const long = nameAr.length > NAME_MAX || nameEn.length > NAME_MAX;
  if (long || (nameAr.trim() === '' && nameEn.trim() === '')) throw new AppError('invalid', 'content.name_invalid');
}

/** What a caller sends for one field; `required` and `hidden` default to false. */
export interface FieldDefInput {
  readonly key: string;
  readonly type: string;
  readonly itemType?: string | undefined;
  readonly refType?: string | undefined;
  readonly labelAr: string;
  readonly labelEn: string;
  readonly required?: boolean | undefined;
  readonly hidden?: boolean | undefined;
}

/** The target type of an entry reference, which an entry reference must have and nothing else may. */
function refTypeOf(input: FieldDefInput, valueType: string): { readonly refType?: string } {
  if (valueType !== 'entry_ref') {
    if (input.refType !== undefined) throw bad('ref_type_on_other', { key: input.key });
    return {};
  }
  if (input.refType === undefined) throw bad('ref_type_required', { key: input.key });
  if (!HANDLE.test(input.refType)) throw bad('bad_ref_type', { key: input.key });
  return { refType: input.refType };
}

function checkOne(input: FieldDefInput): FieldDef {
  if (!KEY.test(input.key)) throw bad('bad_key', { key: input.key });
  if (!isFieldType(input.type)) throw bad('bad_type', { key: input.key });
  if (input.labelAr.length > LABEL_MAX || input.labelEn.length > LABEL_MAX) throw bad('bad_label', { key: input.key });
  if (input.labelAr.trim() === '' && input.labelEn.trim() === '') throw bad('bad_label', { key: input.key });
  const common = { key: input.key, labelAr: input.labelAr, labelEn: input.labelEn, required: input.required === true, hidden: input.hidden === true };
  if (input.type === 'list') {
    if (!isItemType(input.itemType)) throw bad(input.itemType === 'list' ? 'nested_list' : 'list_item_type', { key: input.key });
    return { ...common, type: 'list', itemType: input.itemType, ...refTypeOf(input, input.itemType) };
  }
  if (input.itemType !== undefined) throw bad('item_type_on_scalar', { key: input.key });
  return { ...common, type: input.type, ...refTypeOf(input, input.type) };
}

/** The checked list of definitions: at most 40, keys unique, each well formed. */
export function parseFieldDefs(inputs: readonly FieldDefInput[]): readonly FieldDef[] {
  if (inputs.length > LIMITS.fieldsPerType) throw new AppError('limit', 'content.fields_limit', { details: { max: LIMITS.fieldsPerType } });
  const seen = new Set<string>();
  const defs = inputs.map((input) => {
    const def = checkOne(input);
    if (seen.has(def.key)) throw bad('duplicate_key', { key: def.key });
    seen.add(def.key);
    return def;
  });
  return defs;
}

/** What a field is, for comparing two schemas: a list is its item type inside a list. */
export function shapeOf(def: FieldDef): string {
  const value = def.type === 'list' ? def.itemType ?? '' : def.type;
  const target = value === 'entry_ref' ? `:${def.refType ?? ''}` : '';
  return def.type === 'list' ? `list<${value}${target}>` : `${value}${target}`;
}

export type SchemaChange = { readonly key: string; readonly change: 'removed' | 'type_changed' };

/** The fields of `before` that `after` removes or gives another type: what the stored values and the themes may depend on. */
export function breakingChanges(before: readonly FieldDef[], after: readonly FieldDef[]): readonly SchemaChange[] {
  const next = new Map(after.map((d) => [d.key, d]));
  const changes: SchemaChange[] = [];
  for (const old of before) {
    const now = next.get(old.key);
    if (now === undefined) changes.push({ key: old.key, change: 'removed' });
    else if (shapeOf(now) !== shapeOf(old)) changes.push({ key: old.key, change: 'type_changed' });
  }
  return changes;
}
