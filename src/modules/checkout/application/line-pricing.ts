// One line priced from the catalog, for the cart's page, the checkout page and the order alike (ORD-1): the variant's
// price now plus the add-ons chosen, the copy of what was chosen, and the product's rules of quantity. A browser's
// price or name is never an input here; the line names a variant, option ids and a note.
import { AppError } from '../../../kernel/errors.ts';
import { addonsTotal, chooseAddons, cleanNote, type AddonGroupFacts } from '../domain/addons.ts';
import { checkQuantity, hardCeilingOf } from '../domain/quantity.ts';
import type { RequestedLine } from '../domain/quote.ts';
import { MAX_LINE_QUANTITY, type PricedLine } from '../domain/totals.ts';
import type { VariantFacts } from './ports.ts';

/** The variant and the add-ons priced as a line of `quantity`; or the refusal. `cap` is the merchant's per-line cap. */
export function priceLine(facts: VariantFacts, groups: readonly AddonGroupFacts[], line: Pick<RequestedLine, 'quantity' | 'addonOptionIds' | 'note'>, cap: number): PricedLine {
  if (!facts.published) throw new AppError('conflict', 'checkout.product_unavailable');
  const addons = chooseAddons(groups.filter((g) => g.productId === facts.productId), line.addonOptionIds);
  const note = cleanNote(line.note);
  checkQuantity(facts.rule, line.quantity, cap);
  return {
    variantId: facts.variantId,
    productId: facts.productId,
    quantity: line.quantity,
    unitPriceMinor: facts.priceMinor + addonsTotal(addons),
    titleAr: facts.titleAr,
    titleEn: facts.titleEn,
    variantTitleAr: facts.variantTitleAr,
    variantTitleEn: facts.variantTitleEn,
    sku: facts.sku,
    ...(addons.length === 0 ? {} : { addons }),
    ...(note === '' ? {} : { note }),
    ...(facts.unitAr === '' && facts.unitEn === '' ? {} : { unitAr: facts.unitAr, unitEn: facts.unitEn }),
    ceiling: hardCeilingOf(facts.rule, MAX_LINE_QUANTITY),
  };
}
