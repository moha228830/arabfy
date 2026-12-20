// The one place a policy page is turned into HTML. Every piece of text that
// reaches a page passes `escapeHtml`; nothing here accepts markup. Plain text
// becomes paragraphs: a blank line starts a new one, a single newline is a line break.

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Plain text as paragraphs of escaped HTML. */
export function paragraphsOf(text: string): string {
  return text
    .replaceAll('\r\n', '\n')
    .split(/\n{2,}/u)
    .map((block) => block.trim())
    .filter((block) => block !== '')
    .map((block) => `<p>${escapeHtml(block).replaceAll('\n', '<br>')}</p>`)
    .join('\n');
}

export interface PageShell {
  readonly lang: 'ar' | 'en';
  readonly title: string;
  /** Escaped here. */
  readonly heading: string;
  /** Already-safe HTML: built from `paragraphsOf` and `escapeHtml` only. */
  readonly bodyHtml: string;
  readonly alternate?: { readonly lang: 'ar' | 'en'; readonly href: string; readonly label: string } | undefined;
  readonly homeHref?: string | undefined;
  readonly noindex?: boolean | undefined;
}

const STYLE =
  'body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;color:#1b1b1b;background:#fff;line-height:1.8}' +
  'main{max-width:46rem;margin:0 auto;padding:2rem 1.25rem 4rem}h1{font-size:1.6rem;margin:0 0 1rem}h2{font-size:1.15rem;margin:2rem 0 .5rem}' +
  'p{margin:0 0 1rem}nav{display:flex;gap:1rem;margin-bottom:1.5rem}a{color:#0b5cad}';

export function pageHtml(page: PageShell): string {
  const dir = page.lang === 'ar' ? 'rtl' : 'ltr';
  const links: string[] = [];
  if (page.homeHref !== undefined) links.push(`<a href="${escapeHtml(page.homeHref)}">${page.lang === 'ar' ? 'الرئيسية' : 'Home'}</a>`);
  if (page.alternate !== undefined) {
    links.push(`<a href="${escapeHtml(page.alternate.href)}" hreflang="${page.alternate.lang}" lang="${page.alternate.lang}">${escapeHtml(page.alternate.label)}</a>`);
  }
  return `<!doctype html>
<html lang="${page.lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">${page.noindex === true ? '\n<meta name="robots" content="noindex">' : ''}
<title>${escapeHtml(page.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${links.length === 0 ? '' : `<nav>${links.join('')}</nav>\n`}<h1>${escapeHtml(page.heading)}</h1>
${page.bodyHtml}
</main>
</body>
</html>
`;
}
