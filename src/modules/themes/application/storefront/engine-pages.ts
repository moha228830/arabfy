// The pages the engine writes itself (spec 11.6, 11.7): a store that is not
// open, an address that is nothing, a render that failed. They never come from
// a theme, carry no script, and say both languages because the visitor's is
// not known here. They always ask search engines to stay away.
import { escapeHtml } from './head.ts';

export type EnginePageKind = 'not_found' | 'error' | 'unavailable' | 'store_unavailable' | 'store_gone';

interface PageText {
  readonly status: number;
  readonly ar: string;
  readonly arText: string;
  readonly en: string;
  readonly enText: string;
}

// A store that is waiting for approval, suspended or closed says the same to a shopper and never why (the reason is the
// platform's business). The status tells a crawler what to do: 503 for what may come back, 410 for a store its owner closed.
const STORE_NOT_AVAILABLE = {
  ar: 'هذا المتجر غير متاح حاليًا',
  arText: 'المتجر غير متاح الآن. جرّب الدخول لاحقًا أو تواصل مع صاحب المتجر.',
  en: 'This store is not available right now',
  enText: 'The store cannot be shown at the moment. Please come back later or contact the store owner.',
} as const;

const PAGES: Readonly<Record<EnginePageKind, PageText>> = {
  store_unavailable: { status: 503, ...STORE_NOT_AVAILABLE },
  store_gone: { status: 410, ...STORE_NOT_AVAILABLE },
  not_found: {
    status: 404,
    ar: 'الصفحة غير موجودة',
    arText: 'الصفحة التي تبحث عنها غير موجودة أو انتقلت إلى مكان آخر.',
    en: 'Page not found',
    enText: 'The page you are looking for does not exist or has moved.',
  },
  error: {
    status: 500,
    ar: 'حدث خطأ',
    arText: 'تعذّر عرض هذه الصفحة. حاول مرة أخرى بعد قليل.',
    en: 'Something went wrong',
    enText: 'This page could not be shown. Please try again in a moment.',
  },
  unavailable: {
    status: 503,
    ar: 'الصفحة مشغولة الآن',
    arText: 'استغرق عرض الصفحة وقتًا طويلًا. حاول مرة أخرى بعد قليل.',
    en: 'Temporarily unavailable',
    enText: 'The page took too long to show. Please try again in a moment.',
  },
};

export function enginePageStatus(kind: EnginePageKind): number {
  return PAGES[kind].status;
}

export function enginePageHtml(kind: EnginePageKind): string {
  const page = PAGES[kind];
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(page.ar)} | ${escapeHtml(page.en)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;color:#1b1b1b;background:#fff}main{max-width:32rem;padding:2rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .5rem}p{margin:0 0 1.5rem;color:#5c5650}</style>
</head>
<body data-engine-page="${kind}">
<main>
<h1>${escapeHtml(page.ar)}</h1>
<p>${escapeHtml(page.arText)}</p>
<h1 lang="en" dir="ltr">${escapeHtml(page.en)}</h1>
<p lang="en" dir="ltr">${escapeHtml(page.enText)}</p>
</main>
</body>
</html>
`;
}

const TOO_MANY = {
  ar: { title: 'طلبات كثيرة', text: (minutes: number): string => `وصلتنا منك طلبات كثيرة في وقت قصير. حاول مرة أخرى بعد ${String(minutes)} ${minutes === 1 ? 'دقيقة' : minutes === 2 ? 'دقيقتين' : minutes <= 10 ? 'دقائق' : 'دقيقة'}.` },
  en: { title: 'Too many requests', text: (minutes: number): string => `We received too many requests from you in a short time. Please try again in ${String(minutes)} ${minutes === 1 ? 'minute' : 'minutes'}.` },
} as const;

/** The page a shopper sees when one address goes past a per-address cap (spec 16): in the language of the page they were on, with the wait in minutes. */
export function tooManyRequestsHtml(language: 'ar' | 'en', waitSeconds: number): string {
  const said = TOO_MANY[language];
  const minutes = Math.max(1, Math.ceil(waitSeconds / 60));
  return `<!doctype html>
<html lang="${language}" dir="${language === 'ar' ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(said.title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;color:#1b1b1b;background:#fff}main{max-width:32rem;padding:2rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .5rem}p{margin:0 0 1.5rem;color:#5c5650}</style>
</head>
<body data-engine-page="too_many_requests">
<main>
<h1>${escapeHtml(said.title)}</h1>
<p>${escapeHtml(said.text(minutes))}</p>
</main>
</body>
</html>
`;
}
