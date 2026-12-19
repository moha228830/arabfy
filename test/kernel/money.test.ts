import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { CURRENCIES, CURRENCY_CODES, type CurrencyCode } from '../../src/kernel/money/currencies.ts';
import {
  addMoney,
  formatMoney,
  money,
  multiplyMoney,
  parseMoney,
  percentOfMoney,
  subtractMoney,
  sumMoney,
} from '../../src/kernel/money/money.ts';

function invalidCode(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof AppError && error.kind === 'invalid') return error.code;
    throw error;
  }
  throw new Error('expected an AppError of kind invalid');
}

describe('CAT-2: money is stored as integer minor units and read back exactly', () => {
  it('149.99 QAR is stored as 14999 and read back as 149.99', () => {
    const price = parseMoney('149.99', 'QAR');
    expect(price.minor).toBe(14999n);
    expect(price.currency).toBe('QAR');
    expect(formatMoney(price)).toBe('149.99');
  });

  it('1.500 KWD is stored as 1500 and read back as 1.500', () => {
    const price = parseMoney('1.500', 'KWD');
    expect(price.minor).toBe(1500n);
    expect(formatMoney(price)).toBe('1.500');
  });

  it('fewer digits than the currency allows are padded: 1.5 KWD is 1500', () => {
    expect(parseMoney('1.5', 'KWD').minor).toBe(1500n);
    expect(parseMoney('7', 'SAR').minor).toBe(700n);
  });
});

describe('currency table', () => {
  it('has the digits the spec lists', () => {
    const expected: readonly (readonly [CurrencyCode, number])[] = [
      ['KWD', 3], ['BHD', 3], ['OMR', 3], ['QAR', 2], ['SAR', 2], ['AED', 2], ['EGP', 2], ['USD', 2],
    ];
    for (const [code, digits] of expected) expect(CURRENCIES[code].digits).toBe(digits);
    expect(CURRENCY_CODES.toSorted()).toEqual(expected.map(([c]) => c).toSorted());
  });
});

describe('parseMoney rejects what it cannot read exactly', () => {
  it('rejects more digits than the currency allows', () => {
    expect(invalidCode(() => parseMoney('1.234', 'QAR'))).toBe('money.too_many_digits');
    expect(invalidCode(() => parseMoney('1.5000', 'KWD'))).toBe('money.too_many_digits');
  });

  it('rejects negatives unless allowed', () => {
    expect(invalidCode(() => parseMoney('-1.00', 'QAR'))).toBe('money.negative');
    expect(parseMoney('-1.00', 'QAR', { allowNegative: true }).minor).toBe(-100n);
  });

  it('rejects floats, NaN, exponents and other shapes', () => {
    for (const text of ['NaN', 'Infinity', '1e3', '1.', '.5', '', ' 1', '1 ', '+1', '1,5', '1.2.3', '١٢٣', '0x10', '-']) {
      expect(invalidCode(() => parseMoney(text, 'QAR', { allowNegative: true }))).toBe('money.malformed');
    }
  });

  it('rejects an unknown currency and amounts beyond int64', () => {
    expect(invalidCode(() => parseMoney('1', 'XXX'))).toBe('money.unknown_currency');
    expect(invalidCode(() => parseMoney('92233720368547758.08', 'QAR'))).toBe('money.out_of_range');
    expect(parseMoney('92233720368547758.07', 'QAR').minor).toBe(9223372036854775807n);
  });

  it('negative zero is zero', () => {
    expect(parseMoney('-0.00', 'QAR', { allowNegative: true }).minor).toBe(0n);
    expect(formatMoney(parseMoney('0', 'KWD'))).toBe('0.000');
  });
});

describe('formatMoney', () => {
  it('pads and signs', () => {
    expect(formatMoney(money(5n, 'QAR'))).toBe('0.05');
    expect(formatMoney(money(-5n, 'KWD'))).toBe('-0.005');
    expect(formatMoney(money(123456789n, 'USD'))).toBe('1234567.89');
  });
});

describe('arithmetic', () => {
  it('adds and subtracts in the same currency', () => {
    const a = parseMoney('10.10', 'QAR');
    const b = parseMoney('0.20', 'QAR');
    expect(formatMoney(addMoney(a, b))).toBe('10.30');
    expect(formatMoney(subtractMoney(a, b))).toBe('9.90');
    expect(subtractMoney(b, a).minor).toBe(-990n);
  });

  it('throws invalid on a currency mismatch', () => {
    const q = parseMoney('1', 'QAR');
    const s = parseMoney('1', 'SAR');
    expect(invalidCode(() => addMoney(q, s))).toBe('money.currency_mismatch');
    expect(invalidCode(() => subtractMoney(q, s))).toBe('money.currency_mismatch');
  });

  it('multiplies by an integer quantity only', () => {
    expect(multiplyMoney(parseMoney('0.1', 'KWD'), 3).minor).toBe(300n);
    expect(invalidCode(() => multiplyMoney(parseMoney('1', 'QAR'), 1.5))).toBe('money.bad_quantity');
    expect(invalidCode(() => multiplyMoney(parseMoney('1', 'QAR'), Number.NaN))).toBe('money.bad_quantity');
  });

  it('sums a list, zero when empty', () => {
    expect(sumMoney([], 'QAR').minor).toBe(0n);
    expect(sumMoney([money(1n, 'QAR'), money(2n, 'QAR')], 'QAR').minor).toBe(3n);
  });
});

describe('percentOfMoney rounds half up', () => {
  it('ORD-2: 450 with a 10% coupon, 50 delivery and 10 fee is exactly 465', () => {
    const subtotal = parseMoney('450', 'QAR');
    const discount = percentOfMoney(subtotal, '10', 'half-up');
    const total = addMoney(addMoney(subtractMoney(subtotal, discount), parseMoney('50', 'QAR')), parseMoney('10', 'QAR'));
    expect(formatMoney(total)).toBe('465.00');
  });

  it('rounds the half up and not to even', () => {
    expect(percentOfMoney(money(5n, 'QAR'), '10', 'half-up').minor).toBe(1n); // 0.5 -> 1
    expect(percentOfMoney(money(15n, 'QAR'), '10', 'half-up').minor).toBe(2n); // 1.5 -> 2
    expect(percentOfMoney(money(14n, 'QAR'), '10', 'half-up').minor).toBe(1n); // 1.4 -> 1
    expect(percentOfMoney(money(25n, 'QAR'), '10', 'half-up').minor).toBe(3n); // 2.5 -> 3
  });

  it('takes fractional percents exactly', () => {
    expect(percentOfMoney(parseMoney('100', 'KWD'), '12.5', 'half-up').minor).toBe(12500n);
    expect(percentOfMoney(money(1n, 'QAR'), '0.01', 'half-up').minor).toBe(0n);
  });

  it('rejects a malformed or negative percent', () => {
    for (const p of ['-1', 'abc', '1e1', '', '10.12345']) {
      expect(invalidCode(() => percentOfMoney(money(1n, 'QAR'), p, 'half-up'))).toBe('money.bad_percent');
    }
  });
});

// Small seeded PRNG (mulberry32) so a failure reproduces from the seed.
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('property: random amounts per currency (seed 20260701)', () => {
  const random = prng(20260701);
  const randomMinor = (): bigint => {
    // Mix magnitudes: up to 15 decimal digits, built from integer chunks.
    const digits = 1 + Math.floor(random() * 15);
    let text = '';
    for (let i = 0; i < digits; i++) text += String(Math.floor(random() * 10));
    return BigInt(text);
  };

  for (const code of CURRENCY_CODES) {
    it(`${code}: parse(format(x)) === x and the sum of parts equals the total`, () => {
      for (let i = 0; i < 3000; i++) {
        const x = money(random() < 0.5 ? randomMinor() : -randomMinor(), code);
        const back = parseMoney(formatMoney(x), code, { allowNegative: true });
        expect(back.minor).toBe(x.minor);

        const parts = [randomMinor(), randomMinor(), randomMinor()].map((m) => money(m, code));
        const total = sumMoney(parts, code);
        expect(total.minor).toBe(parts.reduce((s, p) => s + p.minor, 0n));
        // Splitting off a percentage and keeping the rest never loses a unit.
        const cut = percentOfMoney(total, '33.33', 'half-up');
        expect(addMoney(cut, subtractMoney(total, cut)).minor).toBe(total.minor);
        expect(cut.minor >= 0n && cut.minor <= total.minor).toBe(true);
      }
    });
  }
});
