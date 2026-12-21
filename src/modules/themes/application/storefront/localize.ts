// Carrying the page's language on its links and forms (spec 11.3): a shopper reading the second language of a store
// stays in it from page to page, with no cookie (a browse page has none, spec 11.6) and no path prefix a theme
// would have to know. The engine writes `lang=<locale>` onto the root-relative addresses of the finished page, so
// every theme, and every link a merchant typed in a page body, follows without being edited.
//
// Links are changed only on a page that is not in the store's primary language: the primary pages keep their
// clean addresses. A post form (the cart, checkout and contact doors) carries the language as a hidden field in
// every language, last in the form, because the checkout host's page and the redirect after a contact message need to be told.
import type { Locale } from '../../domain/contract.ts';

/** Addresses that are files, not pages: never given a language. */
const FILE_PREFIXES: readonly string[] = ['/assets/', '/_fonts/', '/sample-media/', '/_preview/'];

const ANCHOR = /<a\b[^>]*>/giu;
const FORM = /(<form\b[^>]*>)([\s\S]*?)(<\/form\s*>)/giu;
const HREF = /(\shref\s*=\s*)(?:"([^"]*)"|'([^']*)')/iu;
const ACTION = /\saction\s*=\s*(?:"([^"]*)"|'([^']*)')/iu;
const METHOD = /\smethod\s*=\s*(?:"([^"]*)"|'([^']*)')/iu;
const HAS_LANG = /[?&;]lang=/u;

const isRootRelative = (value: string): boolean => value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\');

/** `value` with `lang=<locale>` in its query (HTML-escaped, as it sits in an attribute). */
function carry(value: string, locale: Locale): string {
  if (!isRootRelative(value) || HAS_LANG.test(value) || FILE_PREFIXES.some((prefix) => value.startsWith(prefix))) return value;
  const hash = value.indexOf('#');
  const base = hash === -1 ? value : value.slice(0, hash);
  const tail = hash === -1 ? '' : value.slice(hash);
  return `${base}${base.includes('?') ? '&amp;' : '?'}lang=${locale}${tail}`;
}

export interface LocalizeInput {
  readonly html: string;
  readonly locale: Locale;
  readonly primary: Locale;
  /** The store has more than one enabled language: with one, there is nothing to carry. */
  readonly multilingual: boolean;
}

export function carryLanguage(input: LocalizeInput): string {
  const { html, locale, primary, multilingual } = input;
  if (!multilingual) return html;
  const other = locale !== primary;
  let out = html;
  if (other) {
    out = out.replace(ANCHOR, (tag) =>
      tag.replace(HREF, (whole: string, lead: string, double: string | undefined, single: string | undefined) => {
        const value = double ?? single ?? '';
        const moved = carry(value, locale);
        return moved === value ? whole : `${lead}"${moved}"`;
      }),
    );
  }
  return out.replace(FORM, (whole: string, tag: string, inside: string, close: string) => {
    const action = ACTION.exec(tag);
    const target = action?.[1] ?? action?.[2];
    if (target === undefined || !isRootRelative(target) || FILE_PREFIXES.some((prefix) => target.startsWith(prefix))) return whole;
    const method = (METHOD.exec(tag)?.[1] ?? METHOD.exec(tag)?.[2] ?? 'get').toLowerCase();
    // A get form (the search) is rewritten only off the primary language; a post form always says which language it was sent from.
    if (method !== 'post' && !other) return whole;
    // At the end of the form, so a theme's own `form input` (the search box's) is still the first one it sees.
    return `${tag}${inside}<input type="hidden" name="lang" value="${locale}">${close}`;
  });
}
