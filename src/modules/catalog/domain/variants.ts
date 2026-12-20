// Options and the variants they make (spec 9.1): up to 3 options and up to 100
// variants. The cap is judged BEFORE anything is created, on the count the
// values would make, and the message carries that count (CAT-5).
import { AppError } from '../../../kernel/errors.ts';
import { money } from '../../../kernel/money/money.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { OptionDef } from './model.ts';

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
    return { nameAr, nameEn, valuesAr, valuesEn };
  });
}

export interface Combination {
  readonly valuesAr: readonly string[];
  readonly valuesEn: readonly string[];
  readonly titleAr: string;
  readonly titleEn: string;
  /** Equal for the same values, whatever else about the variant changed. */
  readonly key: string;
}

export function combinationKey(valuesAr: readonly string[], valuesEn: readonly string[]): string {
  return `${valuesAr.join('\u0001')}\u0002${valuesEn.join('\u0001')}`;
}

/** Every combination, the first option varying slowest: S/Red, S/Blue, M/Red, M/Blue. One empty combination without options. */
export function combinationsOf(options: readonly OptionDef[]): readonly Combination[] {
  let partial: { ar: string[]; en: string[] }[] = [{ ar: [], en: [] }];
  for (const option of options) {
    partial = partial.flatMap((p) => option.valuesEn.map((en, i) => ({ ar: [...p.ar, option.valuesAr[i] ?? ''], en: [...p.en, en] })));
  }
  return partial.map((p) => ({
    valuesAr: p.ar,
    valuesEn: p.en,
    titleAr: p.ar.join(' / '),
    titleEn: p.en.join(' / '),
    key: combinationKey(p.ar, p.en),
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
