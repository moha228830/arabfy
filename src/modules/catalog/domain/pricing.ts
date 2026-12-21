// The price adjustment of the product list (spec 9.1, BLK). A percent is read as text into basis points (hundredths
// of a percent), never as a float; the new price is the EXACT result rounded half up to the minor unit, so 10% of
// 1005 is 1105.5 and becomes 1106, and 4.5 becomes 5. A price is never negative: a fall of 100% or more is refused,
// and the arithmetic cannot go below zero below that.

const PERCENT = /^(-)?(\d{1,4})(?:\.(\d{1,2}))?$/u;
const SCALE = 10_000n;
/** At most a thousand percent more, and never a price of nothing from a fall of a whole 100%. */
const MAX_BASIS_POINTS = 100_000n;
const MIN_BASIS_POINTS = -9_999n;

/** The largest amount a price column holds (signed 64 bits, like the money kernel). */
export const MAX_PRICE_MINOR = 9_223_372_036_854_775_807n;

const ARABIC_INDIC_ZERO = 0x0660;
const EXTENDED_ARABIC_INDIC_ZERO = 0x06f0;

/** Eastern Arabic and Persian digits as Western ones, the Arabic decimal mark as a point, spaces gone. */
export function westernDigits(text: string): string {
  let out = '';
  for (const char of text.normalize('NFKC')) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= ARABIC_INDIC_ZERO && code <= ARABIC_INDIC_ZERO + 9) out += String(code - ARABIC_INDIC_ZERO);
    else if (code >= EXTENDED_ARABIC_INDIC_ZERO && code <= EXTENDED_ARABIC_INDIC_ZERO + 9) out += String(code - EXTENDED_ARABIC_INDIC_ZERO);
    else if (char === '٫') out += '.';
    else out += char;
  }
  return out.trim();
}

/** `10` is 1000, `-12.5` is -1250, `0.01` is 1; undefined for nothing, no change, a third decimal, or past the bounds. */
export function parsePercent(text: string): bigint | undefined {
  const match = PERCENT.exec(westernDigits(text));
  if (match === null) return undefined;
  const [, sign, whole = '', fraction = ''] = match;
  const magnitude = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  const basisPoints = sign === '-' ? -magnitude : magnitude;
  if (basisPoints === 0n || basisPoints < MIN_BASIS_POINTS || basisPoints > MAX_BASIS_POINTS) return undefined;
  return basisPoints;
}

/** `price * (1 + basisPoints / 10000)`, rounded half up, never below zero. */
export function adjustPrice(priceMinor: bigint, basisPoints: bigint): bigint {
  const exactTimesScale = priceMinor * (SCALE + basisPoints);
  const rounded = (exactTimesScale * 2n + SCALE) / (2n * SCALE);
  return rounded < 0n ? 0n : rounded;
}
