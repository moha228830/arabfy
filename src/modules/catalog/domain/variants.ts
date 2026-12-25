// Options and the variants they make (spec 9.1): up to 3 options and up to 100
// variants. The cap is judged BEFORE anything is created, on the count the
// values would make, and the message carries that count (CAT-5).
import { AppError } from '../../../kernel/errors.ts';
import { money } from '../../../kernel/money/money.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { OptionDef, ProductOption } from './model.ts';
import { isUuid } from './stock.ts';

export const MAX_OPTIONS = 3;
export const MAX_VARIANTS = 100;
const MAX_NAME = 100;
const MAX_SKU = 100;

/** How many variants these options make: the product of the value counts (one with no options). */
export function variantCountOf(options: readonly OptionDef[]): number {
  return options.reduce((count, option) => count * option.valuesEn.length, 1);
}

function requireWord(text: string): string {
  if (text.length > MAX_NAME) throw new AppError('invalid', 'catalog.text_too_long');
  return text.trim();
}

/** The options as stored: trimmed, in order, every rule checked. Throws the module's errors. */
export function validateOptions(options: readonly OptionDef[]): readonly OptionDef[] {
  if (options.length > MAX_OPTIONS) throw new AppError('invalid', 'catalog.options_too_many', { details: { max: MAX_OPTIONS } });
  // The cap first: the number is what the merchant needs to hear.
  const count = options.reduce((n, o) => n * Math.max(o.valuesEn.length, 1), 1);
  if (count > MAX_VARIANTS) throw new AppError('invalid', 'catalog.variant_cap', { details: { count, max: MAX_VARIANTS } });
  const claimed = new Set<string>();
  return options.map((option) => {
    const nameAr = requireWord(option.nameAr);
    const nameEn = requireWord(option.nameEn);
    if (nameAr === '' && nameEn === '') throw new AppError('invalid', 'catalog.option_invalid');
    if (option.valuesAr.length !== option.valuesEn.length || option.valuesEn.length === 0) throw new AppError('invalid', 'catalog.option_invalid');
    const valuesAr = option.valuesAr.map(requireWord);
    const valuesEn = option.valuesEn.map(requireWord);
    const seen = new Set<string>();
    valuesEn.forEach((en, i) => {
      const ar = valuesAr[i] ?? '';
      if (en === '' && ar === '') throw new AppError('invalid', 'catalog.option_invalid');
      const key = `${ar}\u0001${en}`;
      if (seen.has(key)) throw new AppError('invalid', 'catalog.option_value_duplicate');
      seen.add(key);
    });
    const valueIds = checkedIds(option.valueIds, valuesEn.length, claimed);
    return { nameAr, nameEn, valuesAr, valuesEn, ...(valueIds === undefined ? {} : { valueIds }) };
  });
}

/** The ids sent with an option's values: one per value, each a uuid or null (a new value), none used twice in the product. */
function checkedIds(ids: OptionDef['valueIds'], count: number, claimed: Set<string>): readonly (string | null)[] | undefined {
  if (ids === undefined) return undefined;
  if (ids.length !== count) throw new AppError('invalid', 'catalog.option_invalid');
  for (const id of ids) {
    if (id === null) continue;
    if (!isUuid(id) || claimed.has(id)) throw new AppError('invalid', 'catalog.option_invalid');
    claimed.add(id);
  }
  return ids;
}

/**
 * The options with an id on every value. A value that came with an id the product has keeps it; one without is the
 * value of the same option that has the same names, when there is one not already spoken for, and otherwise a new one.
 * An id the product does not have is refused.
 */
export function resolveValueIds(current: readonly ProductOption[], options: readonly OptionDef[], newId: () => string): readonly ProductOption[] {
  const known = new Set(current.flatMap((o) => o.valueIds));
  const sent = new Set(options.flatMap((o) => o.valueIds ?? []).filter((id) => id !== null));
  if ([...sent].some((id) => !known.has(id))) throw new AppError('invalid', 'catalog.option_invalid');
  return options.map((option, index) => {
    const had = current[index];
    const valueIds = option.valuesEn.map((en, i) => {
      const given = option.valueIds?.[i] ?? null;
      if (given !== null) return given;
      const same = had?.valueIds.find((id, j) => !sent.has(id) && had.valuesEn[j] === en && had.valuesAr[j] === option.valuesAr[i]);
      if (same !== undefined) sent.add(same);
      return same ?? newId();
    });
    return { nameAr: option.nameAr, nameEn: option.nameEn, valuesAr: option.valuesAr, valuesEn: option.valuesEn, valueIds };
  });
}

export interface Combination {
  readonly valueIds: readonly string[];
  readonly valuesAr: readonly string[];
  readonly valuesEn: readonly string[];
  readonly titleAr: string;
  readonly titleEn: string;
  /** Equal for the same values, whatever they are called and whatever else about the variant changed. */
  readonly key: string;
}

/** A variant is known by the ids of its values: renaming a value does not make it another variant. */
export function combinationKey(valueIds: readonly string[]): string {
  return valueIds.join('\u0001');
}

/** Every combination, the first option varying slowest: S/Red, S/Blue, M/Red, M/Blue. One empty combination without options. */
export function combinationsOf(options: readonly ProductOption[]): readonly Combination[] {
  let partial: { id: string[]; ar: string[]; en: string[] }[] = [{ id: [], ar: [], en: [] }];
  for (const option of options) {
    partial = partial.flatMap((p) => option.valuesEn.map((en, i) => ({
      id: [...p.id, option.valueIds[i] ?? ''],
      ar: [...p.ar, option.valuesAr[i] ?? ''],
      en: [...p.en, en],
    })));
  }
  return partial.map((p) => ({
    valueIds: p.id,
    valuesAr: p.ar,
    valuesEn: p.en,
    titleAr: p.ar.join(' / '),
    titleEn: p.en.join(' / '),
    key: combinationKey(p.id),
  }));
}

const MINOR = /^(0|[1-9][0-9]{0,18})$/u;

/** A price or a price before the discount: whole digits, in the smallest unit, within 64 bits. */
export function parsePriceMinor(text: string, currency: CurrencyCode): bigint {
  if (!MINOR.test(text)) throw new AppError('invalid', 'catalog.price_invalid');
  try {
    return money(BigInt(text), currency).minor;
  } catch {
    throw new AppError('invalid', 'catalog.price_invalid');
  }
}

export function requireSku(sku: string): string {
  const trimmed = sku.trim();
  if (trimmed === '' || trimmed.length > MAX_SKU) throw new AppError('invalid', 'catalog.sku_invalid');
  return trimmed;
}
