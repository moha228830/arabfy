// The one way an amount is written to a reader, shared by the storefront filters, the checkout pages and (as a
// tested copy) the panel: Arabic «45.00 ر.س», English «SAR 45.00». A negative amount keeps its sign in front.
import { currencyLabel } from './currencies.ts';
import { formatMoney, type Money } from './money.ts';

export type DisplayLocale = 'ar' | 'en';

export function formatMoneyFor(value: Money, locale: DisplayLocale): string {
  const negative = value.minor < 0n;
  const body = formatMoney({ minor: negative ? -value.minor : value.minor, currency: value.currency });
  const label = currencyLabel(value.currency, locale);
  return `${negative ? '-' : ''}${locale === 'ar' ? `${body} ${label}` : `${label} ${body}`}`;
}
