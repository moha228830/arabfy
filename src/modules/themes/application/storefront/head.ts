// `content_for_header` (spec 11.3): the part of the page head the engine writes,
// never the theme. Title, description, canonical address, Open Graph, the
// language links and, for a store that is not open to search engines, noindex.
// Structured product data and the icon come later; the theme places this
// string with `{{ content_for_header }}`.
import { storeOrigin, type UrlConfig } from '../../../../kernel/http/urls.ts';
import type { Locale } from '../../domain/contract.ts';

export interface HeadSubject {
  readonly title: string;
  readonly description: string;
  /** A path on the store, or an address on the platform's media host. */
  readonly imageSrc: string | undefined;
  readonly kind: 'product' | 'website';
}

export interface HeadInput {
  readonly urls: UrlConfig;
  readonly subdomain: string;
  readonly locale: Locale;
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
function imageAddress(src: string | undefined, origin: string): string | undefined {
  if (src === undefined || src === '') return undefined;
  if (src.startsWith('/') && !src.startsWith('//') && !src.includes('\\')) return `${origin}${src}`;
  return undefined;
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
  const image = imageAddress(subject?.imageSrc, origin);
  const href = escapeHtml(url);

  const lines = [`<title>${escapeHtml(title)}</title>`];
  if (description !== '') lines.push(meta('name', 'description', description));
  if (input.noindex) lines.push(meta('name', 'robots', 'noindex'));
  lines.push(`<link rel="canonical" href="${href}">`);
  // Only the language this address serves: the others get their own addresses with the language routes.
  lines.push(`<link rel="alternate" hreflang="${input.locale}" href="${href}">`);
  lines.push(`<link rel="alternate" hreflang="x-default" href="${href}">`);
  lines.push(meta('property', 'og:title', pageTitle));
  if (description !== '') lines.push(meta('property', 'og:description', description));
  lines.push(meta('property', 'og:type', subject?.kind ?? 'website'));
  lines.push(meta('property', 'og:url', url));
  lines.push(meta('property', 'og:site_name', input.shopName));
  lines.push(meta('property', 'og:locale', OG_LOCALE[input.locale]));
  if (image !== undefined) lines.push(meta('property', 'og:image', image));
  return lines.join('\n    ');
}
