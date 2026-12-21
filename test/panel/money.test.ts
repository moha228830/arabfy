// Money in the panel: a merchant types 149.99 and the API wants "14999" (spec 6: an integer
// in the smallest unit, a string of digits). The conversion is the one place a price can go wrong.
import { describe, expect, it } from 'vitest';
import { ARABIC_SYMBOLS as KERNEL_SYMBOLS, CURRENCIES } from '../../src/kernel/money/currencies.ts';
import { t } from '../../apps/panel/src/lib/i18n.ts';
import { ARABIC_SYMBOLS, CURRENCY_DIGITS, currencyName, digitsOf, formatMinor, majorToMinor, minorToMajor } from '../../apps/panel/src/lib/money.ts';

describe('majorToMinor', () => {
  it('turns what a merchant types into the smallest unit', () => {
    expect(majorToMinor('149.99', 2)).toBe('14999');
    expect(majorToMinor('150', 2)).toBe('15000');
    expect(majorToMinor('0.5', 2)).toBe('50');
    expect(majorToMinor('0', 2)).toBe('0');
    expect(majorToMinor('1.5', 3)).toBe('1500');
    expect(majorToMinor('007.10', 2)).toBe('710');
  });

  it('reads Arabic-Indic digits and the Arabic decimal mark', () => {
    expect(majorToMinor('٢٥٫٥', 2)).toBe('2550');
    expect(majorToMinor('٠٫٠٥', 2)).toBe('5');
    expect(majorToMinor(' 12.50 ', 2)).toBe('1250');
  });

  it('refuses what is not a price', () => {
    for (const bad of ['', ' ', '-1', '1.234', 'abc', '1.2.3', '1e3', '.', '٫', '12,5', '1,000', '1,000.50', '١٬٢٠٠']) {
      expect(majorToMinor(bad, 2), bad).toBeUndefined();
    }
    expect(majorToMinor('1.5', 0)).toBeUndefined();
  });

  it('keeps a value past the safe integer range exact', () => {
    expect(majorToMinor('90071992547409.93', 2)).toBe('9007199254740993');
  });
});

describe('minorToMajor', () => {
  it('writes the smallest unit back as a price', () => {
    expect(minorToMajor('14999', 2)).toBe('149.99');
    expect(minorToMajor('5', 2)).toBe('0.05');
    expect(minorToMajor('0', 3)).toBe('0.000');
    expect(minorToMajor('1500', 3)).toBe('1.500');
    expect(minorToMajor('9007199254740993', 2)).toBe('90071992547409.93');
  });

  it('round trips', () => {
    for (const minor of ['0', '1', '99', '100', '14999', '123456789']) {
      expect(majorToMinor(minorToMajor(minor, 2), 2)).toBe(minor);
    }
  });
});

describe('currencies', () => {
  it('knows the same digits as the server for every currency (a copy, so a drift fails here)', () => {
    expect(CURRENCY_DIGITS).toEqual(Object.fromEntries(Object.entries(CURRENCIES).map(([code, { digits }]) => [code, digits])));
  });

  it('falls back to two digits for a currency it does not know', () => {
    expect(digitsOf('KWD')).toBe(3);
    expect(digitsOf('XXX')).toBe(2);
  });

  it('formats an amount with its currency', () => {
    expect(formatMinor('14999', 'SAR')).toBe('SAR 149.99');
    expect(formatMinor('1500', 'KWD')).toBe('KWD 1.500');
  });

  it('writes the currency in Arabic letters on an Arabic screen, and keeps a code it has no short form for', () => {
    expect(formatMinor('14999', 'SAR', 'ar')).toBe('149.99 ر.س');
    expect(currencyName('ar', 'XXX')).toBe('XXX');
    expect(currencyName('en', 'SAR')).toBe('SAR');
    expect(t('ar', 'money.hint', { currency: 'SAR' })).toBe('المبلغ بعملة المتجر: ر.س');
    expect(t('en', 'money.hint', { currency: 'SAR' })).toBe('The amount is in the store currency: SAR');
  });
});

describe('the Arabic short forms', () => {
  it('are the server table (a copy, so a drift fails here)', () => {
    expect(ARABIC_SYMBOLS).toEqual(KERNEL_SYMBOLS);
  });
});
