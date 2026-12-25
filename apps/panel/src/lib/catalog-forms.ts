// What the m22 catalog forms turn typed text into and back (spec 18.5). Pure, so each rule is tested alone: a time the merchant
// picks becomes an instant with its offset, tags become a list, a price becomes minor-unit digits, and the lines of a
// choice list become choices.
import type { AddonGroup, FieldChoice, SmartRule } from '../api/catalog-schemas.ts';
import { majorToMinor, minorToMajor, normaliseNumber } from './money.ts';

const pad = (n: number): string => String(n).padStart(2, '0');

/** `2027-03-01T10:30` (what a time box holds) from an ISO instant, in the time of the browser; empty when there is none. */
export function localInput(iso: string | null): string {
  if (iso === null) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** The instant a time box names, as ISO text with its offset (the server wants one); null for an empty box, undefined for a bad one. */
export function isoOf(local: string): string | null | undefined {
  if (local.trim() === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(local)) return undefined;
  const at = new Date(local);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

export const tagsOf = (text: string): readonly string[] => text.split(/[,،]/u).map((tag) => tag.trim()).filter((tag) => tag !== '');

/** A whole number of at least one, from typed text (Arabic digits too); undefined when it is not one. */
export function wholeOf(text: string): number | undefined {
  const plain = normaliseNumber(text);
  if (!/^\d{1,7}$/u.test(plain)) return undefined;
  const n = Number(plain);
  return n >= 1 ? n : undefined;
}

export interface GroupDraft {
  readonly id: string | null;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly min: string;
  readonly max: string;
  readonly options: readonly { readonly id: string | null; readonly nameAr: string; readonly nameEn: string; readonly price: string }[];
}

export const draftOfGroup = (group: AddonGroup, digits: number): GroupDraft => ({
  id: group.id,
  nameAr: group.nameAr,
  nameEn: group.nameEn,
  min: String(group.minChoices),
  max: String(group.maxChoices),
  options: group.options.map((o) => ({ id: o.id, nameAr: o.nameAr, nameEn: o.nameEn, price: minorToMajor(o.priceDeltaMinor, digits) })),
});

export type GroupsCheck =
  | { readonly ok: true; readonly groups: readonly { readonly id: string | null; readonly nameAr: string; readonly nameEn: string; readonly minChoices: number; readonly maxChoices: number; readonly options: readonly { readonly id: string | null; readonly nameAr: string; readonly nameEn: string; readonly priceDeltaMinor: string }[] }[] }
  | { readonly ok: false; readonly why: 'price' | 'choices' };

/** The groups as the server takes them, or why not: a price that is not one, or a group that cannot be satisfied. */
export function checkGroups(drafts: readonly GroupDraft[], digits: number): GroupsCheck {
  const groups = [];
  for (const draft of drafts) {
    const min = Number(normaliseNumber(draft.min));
    const max = Number(normaliseNumber(draft.max));
    const options = [];
    for (const option of draft.options) {
      const price = option.price.trim() === '' ? '0' : majorToMinor(option.price, digits);
      if (price === undefined) return { ok: false, why: 'price' };
      options.push({ id: option.id, nameAr: option.nameAr.trim(), nameEn: option.nameEn.trim(), priceDeltaMinor: price });
    }
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < 1 || min > max || max > options.length || options.length === 0) return { ok: false, why: 'choices' };
    groups.push({ id: draft.id, nameAr: draft.nameAr.trim(), nameEn: draft.nameEn.trim(), minChoices: min, maxChoices: max, options });
  }
  return { ok: true, groups };
}

/** One choice per line, `value=arabic=english` (the labels may be left out: the value stands for both). */
export function parseChoices(text: string): readonly FieldChoice[] | undefined {
  const out: FieldChoice[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const [value = '', ar = '', en = ''] = line.split('=').map((part) => part.trim());
    if (value === '') return undefined;
    out.push({ value, ar: ar === '' ? value : ar, en: en === '' ? (ar === '' ? value : ar) : en });
  }
  return out;
}

export const choicesText = (choices: readonly FieldChoice[]): string => choices.map((c) => `${c.value}=${c.ar}=${c.en}`).join('\n');

export interface RuleDraft {
  /** tag, brand, price_gte, price_lte, in_stock or custom. */
  readonly kind: string;
  readonly value: string;
  /** For a custom field: its definition. */
  readonly def: string;
}

/** The draft of a stored rule. */
export function draftOfRule(rule: Readonly<Record<string, unknown>>, digits: number): RuleDraft {
  const field = rule['field'];
  const value = rule['value'];
  if (field === 'price') return { kind: rule['op'] === 'lte' ? 'price_lte' : 'price_gte', value: typeof value === 'string' ? minorToMajor(value, digits) : '', def: '' };
  if (field === 'in_stock') return { kind: 'in_stock', value: value === false ? 'no' : 'yes', def: '' };
  if (field === 'custom') return { kind: 'custom', value: typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : '', def: typeof rule['def'] === 'string' ? rule['def'] : '' };
  return { kind: field === 'brand' ? 'brand' : 'tag', value: typeof value === 'string' ? value : '', def: '' };
}

/** The rule the server takes from a draft, or undefined when it is incomplete. `defType` says what a custom field's value is. */
export function ruleOf(draft: RuleDraft, digits: number, defType: (def: string) => string | undefined): SmartRule | undefined {
  const value = draft.value.trim();
  switch (draft.kind) {
    case 'tag':
    case 'brand':
      return value === '' ? undefined : { field: draft.kind, value };
    case 'price_gte':
    case 'price_lte': {
      const minor = majorToMinor(value, digits);
      return minor === undefined ? undefined : { field: 'price', op: draft.kind === 'price_gte' ? 'gte' : 'lte', value: minor };
    }
    case 'in_stock':
      return { field: 'in_stock', value: draft.value !== 'no' };
    case 'custom': {
      const type = defType(draft.def);
      if (type === undefined || value === '') return undefined;
      if (type === 'boolean') return { field: 'custom', def: draft.def, op: 'eq', value: value === 'true' };
      if (type === 'number') return /^-?\d+(?:\.\d+)?$/u.test(normaliseNumber(value)) ? { field: 'custom', def: draft.def, op: 'eq', value: Number(normaliseNumber(value)) } : undefined;
      return { field: 'custom', def: draft.def, op: 'eq', value };
    }
    default:
      return undefined;
  }
}
