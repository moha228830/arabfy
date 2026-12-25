// The page of a store its owner paused (spec 17): the store's own name, in the language the visitor asked, saying it
// is closed for now. It comes from the engine, never from a theme, carries no script, and is never kept by any cache.
import { escapeHtml } from './head.ts';
import type { PageResponse } from './types.ts';
import type { Locale } from '../../domain/contract.ts';

/** How long a visitor, or a crawler, is told to wait before asking again: a pause lasts hours to days, so the answer is not "in a moment". */
export const PAUSED_RETRY_AFTER_SECONDS = 3600;

const SAID = {
  ar: { title: 'مغلق مؤقتًا', text: (name: string): string => `${name} مغلق مؤقتًا الآن ولا يستقبل طلبات. عد إلينا لاحقًا.` },
  en: { title: 'Temporarily closed', text: (name: string): string => `${name} is closed for now and takes no orders. Please come back later.` },
} as const;

export function pausedPageHtml(name: string, locale: Locale): string {
  const said = SAID[locale];
  return `<!doctype html>
<html lang="${locale}" dir="${locale === 'ar' ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(said.title)} | ${escapeHtml(name)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;color:#1b1b1b;background:#fff}main{max-width:32rem;padding:2rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .5rem}p{margin:0 0 1.5rem;color:#5c5650}</style>
</head>
<body data-engine-page="store_paused">
<main>
<h1>${escapeHtml(said.title)}</h1>
<p>${escapeHtml(said.text(name))}</p>
</main>
</body>
</html>
`;
}

/** A 503 that says when to come back, and is kept by nobody: the store returns as it was. */
export function pausedResponse(name: string, locale: Locale): PageResponse {
  return {
    kind: 'page',
    status: 503,
    html: pausedPageHtml(name, locale),
    cache: 'none',
    preview: false,
    noindex: true,
    etag: undefined,
    retryAfterSeconds: PAUSED_RETRY_AFTER_SECONDS,
    location: undefined,
    engine: undefined,
  };
}
