// One way to write an amount to a reader: «45.00 ر.س» in Arabic, «SAR 45.00» in English, everywhere (storefront,
// checkout pages, panel).
import { describe, expect, it } from 'vitest';
import { ARABIC_SYMBOLS, CURRENCY_CODES, currencyLabel } from '../../src/kernel/money/currencies.ts';
import { formatMoneyFor } from '../../src/kernel/money/display.ts';
import { money } from '../../src/kernel/money/money.ts';

describe('currency labels', () => {
  it('has an Arabic short form for every currency the platform knows', () => {
    for (const code of CURRENCY_CODES) expect(ARABIC_SYMBOLS[code], code).toBeTruthy();
  });

  it('is the Arabic short form in Arabic and the code in English', () => {
    expect(currencyLabel('SAR', 'ar')).toBe('ر.س');
    expect(currencyLabel('SAR', 'en')).toBe('SAR');
    expect(currencyLabel('XXX', 'ar')).toBe('XXX');
  });
});

describe('formatMoneyFor', () => {
  it('writes the amount first in Arabic and the code first in English', () => {
    expect(formatMoneyFor(money(4500n, 'SAR'), 'ar')).toBe('45.00 ر.س');
    expect(formatMoneyFor(money(4500n, 'SAR'), 'en')).toBe('SAR 45.00');
    expect(formatMoneyFor(money(1500n, 'KWD'), 'en')).toBe('KWD 1.500');
  });
  it('keeps the sign in front of the whole', () => {
    expect(formatMoneyFor(money(-4500n, 'SAR'), 'en')).toBe('-SAR 45.00');
    expect(formatMoneyFor(money(-4500n, 'SAR'), 'ar')).toBe('-45.00 ر.س');
  });
});
