// The provider reports a cost in dollars as a JSON number (OpenRouter
// `usage.cost`). The ledger holds integers of micro-dollars, so the number is
// read through its decimal text and never multiplied as a float (spec §6).

const DECIMAL = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/;
const MICRO_DIGITS = 6;

/** Dollars (as a finite, non-negative JSON number) to whole micro-dollars, half-up. Undefined when not a valid cost. */
export function usdToMicroUsd(usd: unknown): bigint | undefined {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) return undefined;
  // String(number) is the shortest text that reads back to the same number.
  const match = DECIMAL.exec(String(usd));
  if (match === null) return undefined;
  const [, whole = '0', fraction = '', exponentText = '0'] = match;
  const exponent = Number(exponentText);
  // value = digits * 10^(exponent - fraction.length); micro = value * 10^6.
  const digits = BigInt(whole + fraction);
  const shift = exponent - fraction.length + MICRO_DIGITS;
  if (shift >= 0) return digits * 10n ** BigInt(shift);
  const divisor = 10n ** BigInt(-shift);
  return (digits * 2n + divisor) / (divisor * 2n);
}

export function microUsdToUsdText(micro: bigint): string {
  const text = micro.toString().padStart(7, '0');
  return `${text.slice(0, -6)}.${text.slice(-6)}`;
}

