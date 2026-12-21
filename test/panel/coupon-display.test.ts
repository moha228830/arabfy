// How a coupon's discount reads in the panel: «10%», never «10.0000 بالمئة» (the server keeps four decimals).
import { describe, expect, it } from 'vitest';
import { t } from '../../apps/panel/src/lib/i18n.ts';
import { percentText } from '../../apps/panel/src/lib/sales-forms.ts';

describe('the percent of a coupon', () => {
  it('drops the zeros the server pads it with', () => {
    expect(percentText('10.0000')).toBe('10');
    expect(percentText('12.5000')).toBe('12.5');
    expect(percentText('0.0500')).toBe('0.05');
    expect(percentText('100')).toBe('100');
    expect(percentText('7.2500')).toBe('7.25');
  });

  it('is written with a percent sign in both languages, with no «بالمئة» word and no decimals', () => {
    expect(t('en', 'coupons.value.percent', { value: percentText('10.0000') })).toBe('10%');
    expect(t('ar', 'coupons.value.percent', { value: percentText('10.0000') })).toContain('10%');
    expect(t('ar', 'coupons.value.percent', { value: percentText('10.0000') })).not.toContain('بالمئة');
  });
});
