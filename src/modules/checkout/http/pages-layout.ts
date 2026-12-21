// What every page of the checkout host shares: the HTML shell, the escaping, the money, the stylesheet. The pages
// are the engine's: no theme file is loaded, no script runs, no style is written inline; the one stylesheet is
// served from this host itself, so the page's policy says `style-src 'self'` and nothing more (spec 17).
// The shop's name is the only thing a store lends them (its theme's colours are not read: they live in files of
// the theme, which this host never opens).
import type { Language, MessageCatalog } from '../../../kernel/http/messages.ts';
import { formatMoneyFor } from '../../../kernel/money/display.ts';
import { money } from '../../../kernel/money/money.ts';
import { onAccent, type PageStyle } from '../application/page-style.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';

export const STYLESHEET_PATH = '/checkout.css';

/** The Arabic face of every page here: the platform's own Cairo (OFL, themes/_fonts), served by this host at /_fonts/, so no machine falls back to a monospace face. */
export const PLATFORM_FONT_SHEET = '/_fonts/cairo.css';

/** The stylesheet of a store's pages: the host's own file, with the store's name in the query. */
export const stylesheetHref = (subdomain: string | undefined): string => (subdomain === undefined ? STYLESHEET_PATH : `${STYLESHEET_PATH}?s=${subdomain}`);

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(text: string): string {
  return text.replaceAll(/[&<>"']/gu, (char) => ESCAPES[char] ?? char);
}

/** The words of one language, looked up by code. */
export type Say = (code: string) => string;

export function sayIn(messages: MessageCatalog, language: Language): Say {
  return (code) => messages.lookup(code, language) ?? code;
}

/** An amount as the storefront and the panel write it: «45.00 ر.س» in Arabic, «SAR 45.00» in English (kernel/money/display.ts). */
export function amount(minor: string, currency: string, language: Language = 'en'): string {
  return isCurrencyCode(currency) ? formatMoneyFor(money(BigInt(minor), currency), language) : `${minor} ${currency}`;
}

export function pick(language: Language, ar: string, en: string): string {
  return language === 'ar' ? (ar === '' ? en : ar) : en === '' ? ar : en;
}

export interface Shell {
  readonly language: Language;
  readonly title: string;
  readonly shopName: string;
  readonly body: string;
  /** The store whose accent colour and font the page wears. */
  readonly subdomain?: string | undefined;
}

export function shell(page: Shell): string {
  const dir = page.language === 'ar' ? 'rtl' : 'ltr';
  return `<!doctype html>
<html lang="${page.language}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(page.title)}${page.shopName === '' ? '' : ` | ${esc(page.shopName)}`}</title>
<link rel="stylesheet" href="${PLATFORM_FONT_SHEET}">
<link rel="stylesheet" href="${esc(stylesheetHref(page.subdomain))}">
</head>
<body>
<main class="page">
${page.shopName === '' ? '' : `<p class="shop">${esc(page.shopName)}</p>\n`}${page.body}
</main>
</body>
</html>
`;
}

export const STYLESHEET = `*{box-sizing:border-box}
body{margin:0;background:#f6f4f0;color:#1b1b1b;font-family:var(--font,"Cairo",system-ui,-apple-system,"Segoe UI",Tahoma,"Noto Sans Arabic",Arial,sans-serif);line-height:1.6}
:lang(ar),:lang(ar) *{letter-spacing:0}
.page{max-width:40rem;margin:0 auto;padding:1.25rem 1rem 3rem}
.shop{margin:0 0 .25rem;color:#5c5650;font-size:.95rem}
h1{font-size:1.5rem;margin:.25rem 0 1rem}
h2{font-size:1.1rem;margin:1.5rem 0 .5rem}
.card{background:#fff;border:1px solid #d9d2c7;border-radius:.5rem;padding:1rem;margin:0 0 1rem}
.error{background:#fdecea;border:1px solid #a1281b;color:#7a1d13;border-radius:.5rem;padding:.75rem 1rem;margin:0 0 1rem}
.notice{background:#fff7e0;border:1px solid #c9a227;border-radius:.5rem;padding:.75rem 1rem;margin:0 0 1rem}
.lines{list-style:none;margin:0;padding:0}
.lines li{display:flex;justify-content:space-between;gap:1rem;padding:.5rem 0;border-bottom:1px solid #eee7dc}
.lines li:last-child{border-bottom:0}
.muted{color:#5c5650;font-size:.9rem}
.totals{width:100%;border-collapse:collapse;margin-top:.5rem}
.totals td{padding:.25rem 0}
.totals td:last-child{text-align:end;white-space:nowrap}
.totals .grand td{font-weight:700;border-top:1px solid #d9d2c7;padding-top:.5rem}
label{display:block;font-weight:600;margin:.75rem 0 .25rem}
input[type=text],input[type=tel],input[type=email],select,textarea{width:100%;font:inherit;padding:.6rem .7rem;border:1px solid #b9b0a3;border-radius:.4rem;background:#fff;color:inherit}
textarea{min-height:5rem}
.choice{display:flex;align-items:center;gap:.5rem;font-weight:400;margin:.35rem 0}
.choice input{margin:0}
.choices{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:.5rem}
.choices a,.choices strong,.choices button{display:block;padding:.55rem .9rem;border:1px solid #b9b0a3;border-radius:.4rem;background:#fff;text-decoration:none}
.choices button{margin:0;width:auto;min-height:2.75rem;font-weight:400;color:inherit;cursor:pointer}
.choices strong{border-color:var(--accent,#5b2a3c);background:var(--accent,#5b2a3c);color:var(--on-accent,#fff)}
button{margin-top:1.25rem;width:100%;font:inherit;font-weight:700;padding:.8rem 1rem;border:0;border-radius:.5rem;background:var(--accent,#5b2a3c);color:var(--on-accent,#fff);cursor:pointer}
button.secondary{background:#fff;color:var(--accent,#5b2a3c);border:1px solid var(--accent,#5b2a3c);margin-top:.75rem}
button.default-action{position:absolute;margin:0;width:1px;height:1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);opacity:0}
button:disabled{opacity:.5;cursor:not-allowed}
a{color:var(--accent,#5b2a3c)}
a.button{display:block;text-align:center;text-decoration:none;font-weight:700;padding:.8rem 1rem;border-radius:.5rem;background:var(--accent,#5b2a3c);color:var(--on-accent,#fff)}
.status{font-size:1.15rem;font-weight:700;margin:.25rem 0}
.instructions{white-space:pre-wrap;word-break:break-word}
`;

const FONTS: Readonly<Record<'sans' | 'serif', string>> = {
  sans: '"Cairo",system-ui,-apple-system,"Segoe UI",Tahoma,"Noto Sans Arabic",Arial,sans-serif',
  serif: 'Georgia,"Cairo","Noto Naskh Arabic","Times New Roman",serif',
};

/** The engine's stylesheet, with the store's accent colour and font as custom properties on top when it lends them. */
export function stylesheetFor(style: PageStyle): string {
  const lines = [
    ...(style.accent === undefined ? [] : [`--accent:${style.accent}`, `--on-accent:${onAccent(style.accent)}`]),
    ...(style.font === undefined ? [] : [`--font:${FONTS[style.font]}`]),
  ];
  return lines.length === 0 ? STYLESHEET : `:root{${lines.join(';')}}\n${STYLESHEET}`;
}
