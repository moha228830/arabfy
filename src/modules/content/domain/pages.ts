// A page of the store (spec 9.4): a handle, a title and a body in both languages,
// and the theme template it is drawn with. Pure: it throws AppError('invalid')
// with a stable code. The handle is the page's address, so the paths the engine
// serves for itself can never be a page's.
import { AppError } from '../../../kernel/errors.ts';

/** First segments the engine answers for itself (spec 9.4): a page may not take one. */
export const RESERVED_PAGE_HANDLES: readonly string[] = [
  'cart', 'checkout', 'search', 'products', 'product', 'collections', 'collection', 'pages', 'page', 'assets', 'media',
  'account', 'orders', 'order', 'api', 'admin', 'cdn', 'static', 'preview', 'robots.txt', 'sitemap.xml', 'favicon.ico',
];

export const PAGE_LIMITS = { handle: 200, title: 200, body: 50_000 } as const;

const TEMPLATE = /^[a-z0-9_]+(\.[a-z0-9_-]+)?$/u;
// The database's own rule (migration 0003): no whitespace, slash, question mark, hash or percent sign.
const HANDLE = /^[^\s/?#%]+$/u;

export function checkPageHandle(handle: string): string {
  if (handle === '' || handle.length > PAGE_LIMITS.handle || !HANDLE.test(handle) || handle === '.' || handle === '..') {
    throw new AppError('invalid', 'content.page_handle_invalid');
  }
  if (RESERVED_PAGE_HANDLES.includes(handle.toLowerCase())) throw new AppError('invalid', 'content.page_handle_reserved');
  return handle;
}

export function checkTemplate(template: string): string {
  if (!TEMPLATE.test(template)) throw new AppError('invalid', 'content.page_template_invalid');
  return template;
}

/** A page needs a title in at least one language, and no text may be longer than its limit. */
export function checkPageTexts(texts: { readonly titleAr: string; readonly titleEn: string; readonly bodyAr: string; readonly bodyEn: string }): void {
  const { titleAr, titleEn, bodyAr, bodyEn } = texts;
  if ((titleAr.trim() === '' && titleEn.trim() === '') || titleAr.length > PAGE_LIMITS.title || titleEn.length > PAGE_LIMITS.title) {
    throw new AppError('invalid', 'content.page_title_invalid');
  }
  if (bodyAr.length > PAGE_LIMITS.body || bodyEn.length > PAGE_LIMITS.body) throw new AppError('invalid', 'content.page_body_too_long', { details: { max: PAGE_LIMITS.body } });
}
