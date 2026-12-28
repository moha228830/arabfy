// The price of an offered line, by the one discount engine (spec 10.1, 18.15): the line priced as any line is, the
// offer as a percent discount on its product, the tax on the terms the order was made with. Nothing is computed here
// that the engine computes.
import { isAppError } from '../../../kernel/errors.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { computeQuote, priceLine, type Quote } from '../../checkout/index.ts';
import { COD_METHOD } from '../../orders/index.ts';
import type { Version } from '../domain/offer.ts';
import type { OfferOrder, ShopperOffersTx } from './ports.ts';

export interface PricedOffer {
  readonly quote: Quote;
  readonly productHandle: string;
  readonly imageSrc: string | null;
}

/** undefined when the offer cannot be made for this order: the item is in it already, gone, sold out, or needs choices a click cannot make. */
export async function priceOffer(tx: ShopperOffersTx, order: OfferOrder, offerId: string, version: Version, at: Date): Promise<PricedOffer | undefined> {
  const variantId = version.variantId ?? (await tx.firstVariant(version.productId));
  if (variantId === undefined || order.variantIds.has(variantId) || !isCurrencyCode(order.currency)) return undefined;
  const [facts] = await tx.variants([variantId]);
  if (facts === undefined || !facts.published || (facts.available !== null && facts.available < 1 && !facts.preorder)) return undefined;
  let line;
  try {
    line = priceLine(facts, await tx.addonGroups([facts.productId]), { quantity: 1 }, await tx.lineQuantityCap());
  } catch (error) {
    if (isAppError(error)) return undefined;
    throw error;
  }
  const current = await tx.taxFacts([facts.productId]);
  const terms = order.tax;
  const quote = computeQuote({
    currency: order.currency,
    lines: [line],
    zone: { id: order.zone?.id ?? '', nameAr: order.zone?.nameAr ?? '', nameEn: order.zone?.nameEn ?? '', feeMinor: 0n, freeThresholdMinor: null },
    discounts: [
      { id: offerId, code: null, title: '', kind: 'percent', percent: String(version.percent), amountMinor: null, buyQuantity: null, getQuantity: null, getPercent: null, scope: 'products', scopeIds: [facts.productId], combinable: false, createdAt: at, viaCode: false },
    ],
    collections: new Map(),
    paymentMethod: COD_METHOD,
    cod: { enabled: false, feeMinor: 0n },
    tax: {
      exemptProductIds: current.exemptProductIds,
      setup:
        terms === undefined
          ? undefined
          : {
              terms: { rate: terms.rate, inclusive: terms.inclusive, taxDelivery: false, taxCodFee: false },
              seller: { country: terms.country === 'EG' ? 'EG' : 'SA', taxNumber: terms.taxNumber, nameAr: terms.sellerNameAr, nameEn: terms.sellerNameEn, addressAr: terms.sellerAddressAr, addressEn: terms.sellerAddressEn },
            },
    },
  });
  return { quote, productHandle: facts.productHandle, imageSrc: facts.imageSrc };
}
