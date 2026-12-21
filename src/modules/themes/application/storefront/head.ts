// `content_for_header` (spec 11.3): the part of the page head the engine writes,
// never the theme. Title, description, canonical address, Open Graph, the
// language links and, for a store that is not open to search engines, noindex.
// Structured product data and the icon come later; the theme places this
// string with `{{ content_for_header }}`.
import { storeOrigin, mediaOrigin, type UrlConfig } from '../../../../kernel/http/urls.ts';
import { isCurrencyCode } from '../../../../kernel/money/currencies.ts';
import { formatMoney, money } from '../../../../kernel/money/money.ts';
import type { Locale } from '../../domain/contract.ts';

export interface HeadSubject {
  readonly title: string;
  readonly description: string;
  /** A path on the store, or an address on the platform's media host. */
  readonly imageSrc: string | undefined;
  readonly kind: 'product' | 'website';
  /** A product's lowest price, in minor units as digits, and the currency (the `product:price` tags; none for anything else). */
  readonly price?: { readonly amount: string; readonly currency: string } | undefined;
}

export interface HeadInput {
  readonly urls: UrlConfig;
  readonly subdomain: string;
  readonly locale: Locale;
  /** The store's own language and every language it has enabled: with more than one, the head links each (hreflang). Default: just `locale`. */
  readonly primaryLocale?: Locale;
  readonly locales?: readonly Locale[];
  readonly shopName: string;
  /** The clean path of the page; the canonical address is the store's, even on a preview address. */
  readonly path: string;
  readonly subject: HeadSubject | undefined;
  readonly noindex: boolean;
}

const DESCRIPTION_MAX = 160;
const OG_LOCALE: Readonly<Record<Locale, string>> = { ar: 'ar_AR', en: 'en_US' };

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/gu, (char) => ESCAPES[char] ?? char);
}

/** Text for a description: whitespace collapsed, cut at 160 characters. */
export function plainDescription(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().slice(0, DESCRIPTION_MAX);
}

/** An absolute image address, or undefined when the image would come from outside the platform. */
function imageAddress(src: string | undefined, origin: string, media: string): string | undefined {
  if (src === undefined || src === '') return undefined;
  if (src.startsWith('/') && !src.startsWith('//') && !src.includes('\\')) return `${origin}${src}`;
  try {
    const address = new URL(src);
    // The platform's own media host and no other: a link preview must not load a picture from anywhere else.
    return address.origin === media && address.username === '' && address.password === '' ? address.href : undefined;
  } catch {
    return undefined;
  }
}

/** The `product:price` pair, or nothing when the price is not whole minor units of a currency the platform knows. */
function priceTags(price: HeadSubject['price']): string[] {
  if (price === undefined || !/^[0-9]{1,18}$/u.test(price.amount) || !isCurrencyCode(price.currency)) return [];
  return [
    meta('property', 'product:price:amount', formatMoney(money(BigInt(price.amount), price.currency))),
    meta('property', 'product:price:currency', price.currency),
  ];
}

function meta(attribute: 'name' | 'property', key: string, value: string): string {
  return `<meta ${attribute}="${key}" content="${escapeHtml(value)}">`;
}

export function buildContentForHeader(input: HeadInput): string {
  const origin = storeOrigin(input.urls, input.subdomain);
  const url = `${origin}${input.path}`;
  const subject = input.subject;
  const title = subject === undefined || subject.title === '' ? input.shopName : `${subject.title} | ${input.shopName}`;
  const pageTitle = subject?.title === undefined || subject.title === '' ? input.shopName : subject.title;
  const description = subject === undefined ? '' : plainDescription(subject.description);
  const image = imageAddress(subject?.imageSrc, origin, mediaOrigin(input.urls));
  const primary = input.primaryLocale ?? input.locale;
  const locales = input.locales ?? [input.locale];
  // The primary language keeps the clean address; another is the same address with `?lang=` (spec 11.3), so each is shareable.
  const plainAddressOf = (locale: Locale): string => (locale === primary ? url : `${url}?lang=${locale}`);
  const addressOf = (locale: Locale): string => escapeHtml(plainAddressOf(locale));
  const href = addressOf(input.locale);

  const lines = [`<title>${escapeHtml(title)}</title>`];
  if (description !== '') lines.push(meta('name', 'description', description));
  if (input.noindex) lines.push(meta('name', 'robots', 'noindex'));
  lines.push(`<link rel="canonical" href="${href}">`);
  // Each language the store has enabled has its own address; a store with one language links only itself.
  const offered = locales.length > 1 ? locales : [input.locale];
  for (const locale of offered) lines.push(`<link rel="alternate" hreflang="${locale}" href="${addressOf(locale)}">`);
  lines.push(`<link rel="alternate" hreflang="x-default" href="${addressOf(primary)}">`);
  lines.push(meta('property', 'og:title', pageTitle));
  if (description !== '') lines.push(meta('property', 'og:description', description));
  lines.push(meta('property', 'og:type', subject?.kind ?? 'website'));
  lines.push(meta('property', 'og:url', plainAddressOf(input.locale)));
  lines.push(meta('property', 'og:site_name', input.shopName));
  lines.push(meta('property', 'og:locale', OG_LOCALE[input.locale]));
  if (image !== undefined) lines.push(meta('property', 'og:image', image));
  if (subject?.kind === 'product') lines.push(...priceTags(subject.price));
  // The same facts for the readers of Twitter's card: a large card when there is a picture to show.
  lines.push(meta('name', 'twitter:card', image === undefined ? 'summary' : 'summary_large_image'));
  lines.push(meta('name', 'twitter:title', pageTitle));
  if (description !== '') lines.push(meta('name', 'twitter:description', description));
  if (image !== undefined) lines.push(meta('name', 'twitter:image', image));
  return lines.join('\n    ');
}
