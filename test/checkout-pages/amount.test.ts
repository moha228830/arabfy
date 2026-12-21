// An amount on the checkout pages is written the way the storefront and the panel write it (one form).
import { describe, expect, it } from 'vitest';
import { amount } from '../../src/modules/checkout/http/pages-layout.ts';

describe('amount on the checkout pages', () => {
  it('is «45.00 ر.س» in Arabic and «SAR 45.00» in English', () => {
    expect(amount('4500', 'SAR', 'ar')).toBe('45.00 ر.س');
    expect(amount('4500', 'SAR', 'en')).toBe('SAR 45.00');
    expect(amount('1500', 'KWD', 'en')).toBe('KWD 1.500');
  });
});
