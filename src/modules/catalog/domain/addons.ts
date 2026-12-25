// Add-ons (spec 18.5): groups of options on a product, each group with the least and most a shopper may choose. Pure:
// the merchant's input is checked here. The shopper's choice is checked by the checkout (checkout/domain/addons.ts) on the
// server for every line: a browser names option ids and nothing else.
import { AppError } from '../../../kernel/errors.ts';

export const MAX_GROUPS = 10;
export const MAX_OPTIONS = 50;
export const MAX_NAME = 100;

export interface AddonOptionInput {
  /** The id the option was read with: kept, so a cart that holds it keeps working. A new option has none. */
  readonly id?: string | null | undefined;
  readonly nameAr: string;
  readonly nameEn: string;
  /** Minor units of the store's currency, zero or more. */
  readonly priceDeltaMinor: string;
}

export interface AddonGroupInput {
  readonly id?: string | null | undefined;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly minChoices: number;
  readonly maxChoices: number;
  readonly options: readonly AddonOptionInput[];
}

export interface AddonOption {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly priceDeltaMinor: string;
}

export interface AddonGroup {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly minChoices: number;
  readonly maxChoices: number;
  /** A group is required exactly when it asks for at least one choice. */
  readonly required: boolean;
  readonly options: readonly AddonOption[];
}

/** A group ready to write: ids settled, prices as numbers. */
export interface AddonGroupWrite {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly minChoices: number;
  readonly maxChoices: number;
  readonly options: readonly { readonly id: string; readonly nameAr: string; readonly nameEn: string; readonly priceDeltaMinor: bigint }[];
}

const invalid = (code: string, details?: Record<string, unknown>): AppError => new AppError('invalid', code, details === undefined ? {} : { details });

const named = (ar: string, en: string): boolean => ar.trim() !== '' || en.trim() !== '';

function deltaOf(text: string): bigint {
  if (!/^\d{1,15}$/u.test(text)) throw invalid('catalog.addon_price_invalid');
  return BigInt(text);
}

/**
 * Checks the groups a merchant sends and settles their ids: an id that belongs to the product's current groups or options is
 * kept; any other, or none, makes a new one. The groups come back in the order given.
 */
export function checkGroups(groups: readonly AddonGroupInput[], known: { readonly groups: ReadonlySet<string>; readonly options: ReadonlySet<string> }, newId: () => string): readonly AddonGroupWrite[] {
  if (groups.length > MAX_GROUPS) throw invalid('catalog.addon_limit', { groups: MAX_GROUPS });
  const usedGroups = new Set<string>();
  const usedOptions = new Set<string>();
  const settle = (id: string | null | undefined, from: ReadonlySet<string>, used: Set<string>): string => {
    const keep = id !== undefined && id !== null && from.has(id) && !used.has(id);
    const settled = keep ? id : newId();
    used.add(settled);
    return settled;
  };
  return groups.map((group) => {
    if (!named(group.nameAr, group.nameEn) || group.nameAr.length > MAX_NAME || group.nameEn.length > MAX_NAME) throw invalid('catalog.addon_name_invalid');
    if (group.options.length === 0 || group.options.length > MAX_OPTIONS) throw invalid('catalog.addon_limit', { options: MAX_OPTIONS });
    const { minChoices: min, maxChoices: max } = group;
    // A group must be satisfiable: it cannot ask for more choices than it offers, and it always allows at least one.
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < 1 || min > max || max > group.options.length) throw invalid('catalog.addon_choices_invalid');
    return {
      id: settle(group.id, known.groups, usedGroups),
      nameAr: group.nameAr.trim(),
      nameEn: group.nameEn.trim(),
      minChoices: min,
      maxChoices: max,
      options: group.options.map((option) => {
        if (!named(option.nameAr, option.nameEn) || option.nameAr.length > MAX_NAME || option.nameEn.length > MAX_NAME) throw invalid('catalog.addon_name_invalid');
        return { id: settle(option.id, known.options, usedOptions), nameAr: option.nameAr.trim(), nameEn: option.nameEn.trim(), priceDeltaMinor: deltaOf(option.priceDeltaMinor) };
      }),
    };
  });
}
