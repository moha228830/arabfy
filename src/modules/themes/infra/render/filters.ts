// Engine filters that need the shop or the locale: money and t
// (docs/spec/theme-liquid.md), and the registration of all engine filters.
import type { Context, FilterImplOptions, Liquid } from 'liquidjs';
import type { Locale } from '../../domain/contract.ts';
import { formatMoney } from '../../../../kernel/money/money.ts';
import { isCurrencyCode } from '../../../../kernel/money/currencies.ts';
import { envOf } from './env.ts';
import { HTML_FILTERS, splitArgs } from './filters-html.ts';
import { escapeHtml, SafeHtml, stringifyValue } from './safe.ts';

interface FilterThis {
  readonly context: Context;
}

/** The short form of each currency in Arabic (spec §11.3 shows `125.00 ر.ق`). */
const ARABIC_SYMBOLS: Readonly<Record<string, string>> = {
  QAR: 'ر.ق', SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', BHD: 'د.ب', OMR: 'ر.ع', EGP: 'ج.م', USD: '$',
};

function minorUnits(value: unknown): bigint | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? BigInt(Math.round(n)) : undefined;
}

function formatPrice(value: unknown, currency: string, locale: Locale, withCurrency: boolean): string {
  const minor = minorUnits(value);
  if (minor === undefined) return '';
  if (!isCurrencyCode(currency)) throw new Error(`money: unknown shop currency "${currency}"`);
  const amount = formatMoney({ minor, currency });
  if (!withCurrency) return amount;
  return locale === 'ar' ? `${amount} ${ARABIC_SYMBOLS[currency] ?? currency}` : `${currency} ${amount}`;
}

async function money(this: FilterThis, value: unknown): Promise<string> {
  const env = envOf(this.context);
  return formatPrice(value, (await env.shop()).currency, env.request.locale, true);
}

async function moneyWithoutCurrency(this: FilterThis, value: unknown): Promise<string> {
  const env = envOf(this.context);
  return formatPrice(value, (await env.shop()).currency, env.request.locale, false);
}

function lookup(tree: unknown, key: string): string | undefined {
  let node: unknown = tree;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, part)) return undefined;
    node = Reflect.get(node, part);
  }
  return typeof node === 'string' ? node : undefined;
}

/** `{{ 'key' | t: name: value }}`; a missing key shows the key, and `_html` keys keep their markup. */
function translate(this: FilterThis, key: unknown, ...args: unknown[]): string | SafeHtml {
  const env = envOf(this.context);
  const name = stringifyValue(key);
  const text = lookup(env.theme.translations(env.request.locale), name);
  if (text === undefined) return name;
  const { named } = splitArgs(args);
  const isHtml = name.endsWith('_html');
  const filled = text.replace(/\{\{\s*([\w.]+)\s*\}\}/gu, (_whole, field: string) => {
    const raw = Object.hasOwn(named, field) ? stringifyValue(named[field]) : '';
    return isHtml ? escapeHtml(raw) : raw;
  });
  return isHtml ? new SafeHtml(filled) : filled;
}

const ENGINE_FILTERS: Readonly<Record<string, FilterImplOptions>> = {
  money,
  money_without_currency: moneyWithoutCurrency,
  t: translate,
  ...HTML_FILTERS,
};

export function registerEngineFilters(liquid: Liquid): void {
  for (const [name, filter] of Object.entries(ENGINE_FILTERS)) liquid.registerFilter(name, filter);
}
