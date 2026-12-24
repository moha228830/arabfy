// What b9 looks for in the literal HTML of a Liquid file: an inline script, an
// event-handler attribute, a `javascript:` URL, a URL to another host, and the
// CSS inside `<style>` and `style=""`. The input is the scan's skeleton: the
// file's HTML with a mark where each Liquid tag or output stood.
import { scanCss } from './css-scan.ts';
import { decodeEntities, isExternalUrl, isScriptUrl, isWhatsappLink } from './urls.ts';

export type HtmlFindingKind = 'inline_script' | 'event_attribute' | 'javascript_url' | 'external_url' | 'css_external';

export interface HtmlFinding {
  readonly kind: HtmlFindingKind;
  readonly detail: string;
  readonly line: number;
}

/** Attributes that hold a URL the browser may fetch or follow. */
const URL_ATTRIBUTES: ReadonlySet<string> = new Set(['href', 'src', 'srcset', 'action', 'formaction', 'poster', 'data', 'background', 'xlink:href', 'ping', 'cite', 'longdesc', 'manifest', 'usemap', 'icon']);

const ATTRIBUTE = /([^\s"'<>/=\uE000][^\s"'<>/=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;

interface Attribute {
  readonly name: string;
  readonly value: string;
}

function attributesOf(inner: string): Attribute[] {
  return [...inner.matchAll(ATTRIBUTE)].map((m) => ({ name: (m[1] ?? '').toLowerCase(), value: m[2] ?? m[3] ?? m[4] ?? '' }));
}

/** Where the tag that opens at `from` ends: the next `>` outside quotes. */
function tagEnd(text: string, from: number): number {
  let quote = '';
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i] ?? '';
    if (quote !== '') {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return text.length;
}

function urlCandidates(name: string, value: string): string[] {
  if (name === 'srcset') return value.split(',').map((part) => part.trim().split(/\s+/u)[0] ?? '');
  return [value];
}

function judgeAttributes(tag: string, attrs: readonly Attribute[], line: number, out: HtmlFinding[]): void {
  const refresh = attrs.some((a) => a.name === 'http-equiv' && a.value.trim().toLowerCase() === 'refresh');
  for (const attr of attrs) {
    if (/^on[a-z]/u.test(attr.name)) {
      out.push({ kind: 'event_attribute', detail: `<${tag} ${attr.name}=…>`, line });
    }
    if (isScriptUrl(attr.value)) out.push({ kind: 'javascript_url', detail: `<${tag} ${attr.name}="${attr.value.trim()}">`, line });
    if (attr.name === 'style') {
      for (const f of scanCss(decodeEntities(attr.value), line)) out.push({ kind: 'css_external', detail: `style attribute: ${f.detail}`, line });
    }
    const urls = URL_ATTRIBUTES.has(attr.name) ? urlCandidates(attr.name, attr.value) : refresh && attr.name === 'content' ? [/url\s*=\s*(\S+)/iu.exec(attr.value)?.[1] ?? ''] : [];
    for (const url of urls) {
      // The order-by-WhatsApp link (spec 10.5) is the one place a link may leave the platform.
      if (tag === 'a' && attr.name === 'href' && isWhatsappLink(url)) continue;
      if (isExternalUrl(url)) out.push({ kind: 'external_url', detail: `<${tag} ${attr.name}="${url.trim()}">`, line });
    }
  }
}

export function scanHtml(skeleton: string): HtmlFinding[] {
  const out: HtmlFinding[] = [];
  const lineAt = (index: number): number => 1 + (skeleton.slice(0, index).match(/\n/gu)?.length ?? 0);
  let i = 0;
  while (i < skeleton.length) {
    const open = skeleton.indexOf('<', i);
    if (open === -1) break;
    if (skeleton.startsWith('<!--', open)) {
      const close = skeleton.indexOf('-->', open + 4);
      i = close === -1 ? skeleton.length : close + 3;
      continue;
    }
    const head = /^<([a-zA-Z][^\s/>\uE000]*)/u.exec(skeleton.slice(open, open + 64));
    if (head === null) {
      i = open + 1;
      continue;
    }
    const tag = (head[1] ?? '').toLowerCase();
    const end = tagEnd(skeleton, open + head[0].length);
    const attrs = attributesOf(skeleton.slice(open + head[0].length, end));
    const line = lineAt(open);
    judgeAttributes(tag, attrs, line, out);
    i = end + 1;
    if (tag === 'script' || tag === 'style') {
      const close = skeleton.toLowerCase().indexOf(`</${tag}`, i);
      const body = skeleton.slice(i, close === -1 ? skeleton.length : close);
      if (tag === 'script' && !attrs.some((a) => a.name === 'src')) out.push({ kind: 'inline_script', detail: '<script> without src', line });
      if (tag === 'style') for (const f of scanCss(body, line)) out.push({ kind: 'css_external', detail: f.detail, line: f.line });
      i = close === -1 ? skeleton.length : close;
    }
  }
  return out;
}
