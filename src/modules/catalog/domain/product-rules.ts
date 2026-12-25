// What a product may say about itself beyond its words (spec 18.5): brand, tags, a schedule, pre-order, selling by
// weight and the least and most of one line. Pure: a patch comes in, a checked patch comes out, or an AppError.
import { AppError } from '../../../kernel/errors.ts';

export const MAX_BRAND = 100;
export const MAX_TAGS = 30;
export const MAX_TAG = 40;
export const MAX_UNIT = 30;
/** The most a line may hold, in the unit the product is sold by. */
export const MAX_QUANTITY = 1_000_000;

export interface ProductSettingsInput {
  readonly brand?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  /** An ISO time with its offset, or null to clear. */
  readonly publishAt?: string | null | undefined;
  readonly unpublishAt?: string | null | undefined;
  readonly preorder?: boolean | undefined;
  /** YYYY-MM-DD, or null to clear. */
  readonly preorderExpectedOn?: string | null | undefined;
  readonly soldByWeight?: boolean | undefined;
  readonly unitAr?: string | undefined;
  readonly unitEn?: string | undefined;
  readonly quantityStep?: number | undefined;
  readonly minQuantity?: number | undefined;
  /** null clears the ceiling. */
  readonly maxQuantity?: number | null | undefined;
}

/** What the product holds of these now: the base a patch is judged against. */
export interface ProductSettings {
  readonly publishAt: Date | null;
  readonly unpublishAt: Date | null;
  readonly soldByWeight: boolean;
  readonly unitAr: string;
  readonly unitEn: string;
  readonly quantityStep: number;
  readonly minQuantity: number;
  readonly maxQuantity: number | null;
}

/** The columns a checked patch writes. */
export interface ProductSettingsPatch {
  readonly brand?: string;
  readonly tags?: readonly string[];
  readonly publishAt?: Date | null;
  readonly unpublishAt?: Date | null;
  readonly preorder?: boolean;
  readonly preorderExpectedOn?: string | null;
  readonly soldByWeight?: boolean;
  readonly unitAr?: string;
  readonly unitEn?: string;
  readonly quantityStep?: number;
  readonly minQuantity?: number;
  readonly maxQuantity?: number | null;
}

const invalid = (code: string): AppError => new AppError('invalid', code);

/** Tags: trimmed, single-spaced, no empty one, each at most 40 characters, none twice (compared without case), at most 30. */
export function cleanTags(tags: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim().replaceAll(/\s+/gu, ' ');
    if (tag === '') continue;
    if (tag.length > MAX_TAG) throw invalid('catalog.tag_invalid');
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  if (out.length > MAX_TAGS) throw invalid('catalog.tag_invalid');
  return out;
}

function timeOf(value: string | null): Date | null {
  if (value === null) return null;
  // An offset is required: a time with none would mean the server's idea of where the merchant is.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) throw invalid('catalog.schedule_invalid');
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) throw invalid('catalog.schedule_invalid');
  return at;
}

function dayOf(value: string | null): string | null {
  if (value === null) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  const day = match === null ? undefined : new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (match === null || day === undefined || day.toISOString().slice(0, 10) !== value) throw invalid('catalog.date_invalid');
  return value;
}

function whole(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_QUANTITY) throw invalid(code);
  return value;
}

/** The checked patch. `current` is what the product holds now: a rule that spans two fields is judged on the result. */
export function checkSettings(input: ProductSettingsInput, current: ProductSettings): ProductSettingsPatch {
  const publishAt = input.publishAt === undefined ? undefined : timeOf(input.publishAt);
  const unpublishAt = input.unpublishAt === undefined ? undefined : timeOf(input.unpublishAt);
  const start = publishAt === undefined ? current.publishAt : publishAt;
  const end = unpublishAt === undefined ? current.unpublishAt : unpublishAt;
  if (start !== null && end !== null && start.getTime() >= end.getTime()) throw invalid('catalog.schedule_order');

  const step = input.quantityStep === undefined ? current.quantityStep : whole(input.quantityStep, 'catalog.quantity_rule_invalid');
  const min = input.minQuantity === undefined ? current.minQuantity : whole(input.minQuantity, 'catalog.quantity_rule_invalid');
  const max = input.maxQuantity === undefined ? current.maxQuantity : input.maxQuantity === null ? null : whole(input.maxQuantity, 'catalog.quantity_rule_invalid');
  if (min % step !== 0 || (max !== null && (max < min || max % step !== 0))) throw invalid('catalog.quantity_rule_invalid');

  const unitAr = input.unitAr ?? current.unitAr;
  const unitEn = input.unitEn ?? current.unitEn;
  if (unitAr.length > MAX_UNIT || unitEn.length > MAX_UNIT) throw invalid('catalog.unit_invalid');
  const weight = input.soldByWeight ?? current.soldByWeight;
  if (weight && unitAr.trim() === '' && unitEn.trim() === '') throw invalid('catalog.unit_invalid');

  if (input.brand !== undefined && input.brand.length > MAX_BRAND) throw invalid('catalog.text_too_long');
  return {
    ...(input.brand === undefined ? {} : { brand: input.brand.trim() }),
    ...(input.tags === undefined ? {} : { tags: cleanTags(input.tags) }),
    ...(publishAt === undefined ? {} : { publishAt }),
    ...(unpublishAt === undefined ? {} : { unpublishAt }),
    ...(input.preorder === undefined ? {} : { preorder: input.preorder }),
    ...(input.preorderExpectedOn === undefined ? {} : { preorderExpectedOn: dayOf(input.preorderExpectedOn) }),
    ...(input.soldByWeight === undefined ? {} : { soldByWeight: input.soldByWeight }),
    ...(input.unitAr === undefined ? {} : { unitAr }),
    ...(input.unitEn === undefined ? {} : { unitEn }),
    ...(input.quantityStep === undefined ? {} : { quantityStep: step }),
    ...(input.minQuantity === undefined ? {} : { minQuantity: min }),
    ...(input.maxQuantity === undefined ? {} : { maxQuantity: max }),
  };
}

/** A barcode: letters and digits and the few signs real ones use, at most 64. Empty clears it. */
export function requireBarcode(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length > 64 || !/^[0-9A-Za-z._\-/ ]*$/u.test(trimmed)) throw invalid('catalog.barcode_invalid');
  return trimmed;
}

/** A weight in whole grams, or null. */
export function requireWeight(value: number | null): number | null {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000) throw invalid('catalog.weight_invalid');
  return value;
}
