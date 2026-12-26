// Shipping rates (spec 18.7), pure: no database, no clock. A zone has one default method that is its own fee and
// free threshold (the zones of before keep giving the same fee), and may have more methods, each of one rate kind:
//   fixed   one fee;
//   weight  bands over the cart's weight in grams;
//   value   bands over the cart's value before the discounts.
// A band holds up to and including its `upTo`; the last band may be open (no `upTo`). A cart beyond the last closed
// band has no price from this method, so the method is not offered to it. The free threshold, when the method has one,
// is compared by the discount engine with the subtotal AFTER the discount (spec 10.1), so it is carried on as it is.
import { AppError } from '../../../kernel/errors.ts';

export const RATE_KINDS = ['fixed', 'weight', 'value'] as const;
export type RateKind = (typeof RATE_KINDS)[number];

export interface RateBand {
  /** Inclusive upper bound: grams for a weight method, minor units for a value method. Null: no upper bound. */
  readonly upToMinor: bigint | null;
  readonly feeMinor: bigint;
}

export interface MethodTerms {
  /** Null for the zone's own default method. */
  readonly id: string | null;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly kind: RateKind;
  /** The fee of a fixed method. */
  readonly feeMinor: bigint | null;
  readonly freeThresholdMinor: bigint | null;
  readonly bands: readonly RateBand[];
}

/** What a cart is to a rate: how heavy and how much it is worth before the discounts. */
export interface CartMeasure {
  readonly weightGrams: bigint;
  readonly subtotalMinor: bigint;
}

export const MAX_BANDS = 20;

/** The fee of the first band that holds the measure; undefined when the measure is beyond every closed band. */
export function bandFee(bands: readonly RateBand[], measure: bigint): bigint | undefined {
  for (const band of bands) if (band.upToMinor === null || measure <= band.upToMinor) return band.feeMinor;
  return undefined;
}

/** The fee and free threshold this method asks for this cart, or undefined when the method does not serve it. */
export function rateFor(method: MethodTerms, cart: CartMeasure): { readonly feeMinor: bigint; readonly freeThresholdMinor: bigint | null } | undefined {
  const measured = method.kind === 'fixed' ? undefined : method.kind === 'weight' ? cart.weightGrams : cart.subtotalMinor;
  const fee = measured === undefined ? (method.feeMinor ?? 0n) : bandFee(method.bands, measured);
  return fee === undefined ? undefined : { feeMinor: fee, freeThresholdMinor: method.freeThresholdMinor };
}

/** The bands as a merchant may leave them: at least one, rising, only the last open, no negative fee. Throws `invalid` with a code. */
export function checkBands(kind: RateKind, bands: readonly RateBand[]): void {
  if (kind === 'fixed') {
    if (bands.length > 0) throw new AppError('invalid', 'checkout.bands_on_fixed');
    return;
  }
  if (bands.length === 0 || bands.length > MAX_BANDS) throw new AppError('invalid', 'checkout.bands_count');
  let previous = 0n;
  bands.forEach((band, i) => {
    if (band.feeMinor < 0n) throw new AppError('invalid', 'checkout.band_fee_invalid');
    if (band.upToMinor === null) {
      if (i !== bands.length - 1) throw new AppError('invalid', 'checkout.band_open_not_last');
      return;
    }
    if (band.upToMinor <= previous) throw new AppError('invalid', 'checkout.bands_not_rising');
    previous = band.upToMinor;
  });
}

/** The weight of a cart in grams: a line sold by weight counts grams as its quantity; any other line is its variant's weight times the quantity. */
export function cartWeightGrams(lines: readonly { readonly quantity: number; readonly soldByWeight: boolean; readonly weightGrams: number | null }[]): bigint {
  return lines.reduce((sum, l) => sum + (l.soldByWeight ? BigInt(l.quantity) : BigInt(l.weightGrams ?? 0) * BigInt(l.quantity)), 0n);
}

export interface AreaRule {
  readonly zoneId: string;
  readonly country: string;
  readonly region: string;
  readonly city: string;
}

export interface AddressSpot {
  readonly country?: string | undefined;
  readonly region?: string | undefined;
  readonly city?: string | undefined;
}

/** Letters as one: case, Arabic diacritics and the tatweel dropped, the alef, yaa and taa marbuta forms joined, spaces collapsed. */
export function foldPlace(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll(/[\u064B-\u065F\u0670\u0640]/gu, '')
    .replaceAll(/[أإآٱ]/gu, 'ا')
    .replaceAll('ى', 'ي')
    .replaceAll('ة', 'ه')
    .replaceAll(/\s+/gu, ' ')
    .trim();
}

/**
 * The zone whose area matches the address most narrowly: a city rule beats a region rule beats a country rule. An area with
 * a city holds only that city of that country (and region, when it names one). Undefined when none matches.
 */
export function zoneForAddress(areas: readonly AreaRule[], address: AddressSpot): string | undefined {
  const country = foldPlace(address.country ?? '');
  const region = foldPlace(address.region ?? '');
  const city = foldPlace(address.city ?? '');
  let best: { readonly zoneId: string; readonly rank: number } | undefined;
  for (const area of areas) {
    if (foldPlace(area.country) !== country || country === '') continue;
    const wantRegion = foldPlace(area.region);
    const wantCity = foldPlace(area.city);
    if (wantRegion !== '' && wantRegion !== region) continue;
    if (wantCity !== '' && wantCity !== city) continue;
    const rank = (wantCity === '' ? 0 : 2) + (wantRegion === '' ? 0 : 1) + 1;
    if (best === undefined || rank > best.rank) best = { zoneId: area.zoneId, rank };
  }
  return best?.zoneId;
}
