// What b9 looks for in CSS: an `@import` of, or a `url()` to, another site.
// Local files are fine (the CSP allows 'self'); anything with a host is not.
import { isExternalUrl } from './urls.ts';

export interface CssFinding {
  readonly detail: string;
  readonly line: number;
}

/** CSS escapes (`\68 ttp`) undone, so an escaped scheme is read as what the browser reads. */
function unescapeCss(text: string): string {
  return text.replace(/\\([0-9a-f]{1,6})\s?/giu, (_, hex: string) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff))).replace(/\\(.)/gu, '$1');
}

export function scanCss(source: string, firstLine = 1): CssFinding[] {
  const text = unescapeCss(source.replace(/\/\*[\s\S]*?\*\//gu, (comment) => comment.replace(/[^\n]/gu, ' ')));
  const findings: CssFinding[] = [];
  const lineAt = (index: number): number => firstLine + (text.slice(0, index).match(/\n/gu)?.length ?? 0);
  const note = (kind: string, url: string, index: number): void => {
    if (isExternalUrl(url)) findings.push({ detail: `${kind} ${url.trim()}`, line: lineAt(index) });
  };
  for (const m of text.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/giu)) note('@import', m[1] ?? '', m.index);
  for (const m of text.matchAll(/url\(\s*(["']?)([^)"']*)\1\s*\)/giu)) note('url()', m[2] ?? '', m.index);
  for (const m of text.matchAll(/image-set\(\s*["']([^"']+)["']/giu)) note('image-set()', m[1] ?? '', m.index);
  return findings;
}
