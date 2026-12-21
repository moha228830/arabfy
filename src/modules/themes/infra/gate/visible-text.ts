// The text a visitor reads on a rendered page (spec §11.5 b10): the text of
// the body and the attributes that are spoken or shown (alt, title,
// placeholder, aria-label). Scripts, styles and comments are not text.
import { decodeEntities } from './urls.ts';

const SHOWN_ATTRIBUTES = ['alt', 'title', 'placeholder', 'aria-label'] as const;

function entities(text: string): string {
  return decodeEntities(text)
    .replace(/&nbsp;/giu, ' ')
    .replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'")
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&[a-z][a-z0-9]*;/giu, ' ');
}

export function visibleFragments(html: string): string[] {
  const bodyStart = html.search(/<body[\s>]/iu);
  const body = bodyStart === -1 ? html : html.slice(bodyStart);
  const stripped = body
    .replace(/<!--[\s\S]*?-->/gu, ' ')
    .replace(/<script[\s\S]*?<\/script\s*>/giu, ' ')
    .replace(/<style[\s\S]*?<\/style\s*>/giu, ' ')
    // A language's own name, written in that language and marked with it (`<a hreflang lang>`): the switcher, not the page's text.
    .replace(/<a\b[^>]*\shreflang\s*=[^>]*\slang\s*=[^>]*>[\s\S]*?<\/a\s*>/giu, ' ');
  const fragments: string[] = [];
  for (const tag of stripped.matchAll(/<[a-zA-Z][^>]*>/gu)) {
    for (const name of SHOWN_ATTRIBUTES) {
      const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'iu').exec(tag[0]);
      const value = m?.[1] ?? m?.[2];
      if (value !== undefined) fragments.push(entities(value));
    }
  }
  for (const text of stripped.replace(/<[^>]*>/gu, '\n').split('\n')) fragments.push(entities(text));
  return fragments.map((f) => f.replace(/\s+/gu, ' ').trim()).filter((f) => f !== '');
}
