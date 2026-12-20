// The content-security policy of the merchant page (spec 17, SEC-14). The page
// carries inline scripts and one inline event handler, which it cannot be asked
// to give up (it is copied unchanged, 13.1). So each is allowed by the hash of
// its own text, computed from the file the server is about to send: a script
// that is not in the file, or an edit that changes one, runs nothing until the
// hash follows, and a hash cannot be forged by anyone who cannot edit the file.
// Nothing here is a constant copied from the page.
import { createHash } from 'node:crypto';
import type { UrlConfig } from '../../../kernel/http/urls.ts';

const INLINE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/giu;
const HANDLER_ATTRIBUTE = /\s(on[a-z]+)\s*=\s*"([^"]*)"/giu;

/** A browser reads a script's text with line ends already folded to LF, so that is the text hashed. */
function sha256(text: string): string {
  const seen = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  return `'sha256-${createHash('sha256').update(seen, 'utf8').digest('base64')}'`;
}

/** The sources of the inline scripts of a page, `<script src>` excluded. */
export function inlineScripts(html: string): string[] {
  return [...html.matchAll(INLINE_SCRIPT)]
    .filter((match) => !/\bsrc\s*=/iu.test(match[1] ?? ''))
    .map((match) => match[2] ?? '')
    .filter((text) => text.trim() !== '');
}

/**
 * The inline event handlers written in the page's markup. Only the markup is
 * read: the same words inside a script are strings the script writes later, and
 * a handler made that way is refused by the policy, as it should be.
 */
export function inlineHandlers(html: string): string[] {
  const markup = html.replaceAll(INLINE_SCRIPT, (script) => script.replace(/>[\s\S]*<\/script\s*>/iu, '></script>'));
  return [...markup.matchAll(HANDLER_ATTRIBUTE)].map((match) => match[2] ?? '');
}

export interface PolicyOptions {
  /** The origins the preview frame may load, written as the browser compares them (scheme, host, port). */
  readonly frameSources?: readonly string[];
}

/** The `Content-Security-Policy` of a page: what it loads from itself, what runs by hash, who may frame it. */
export function pagePolicy(html: string, options: PolicyOptions = {}): string {
  const scripts = [...new Set(inlineScripts(html).map(sha256))];
  const handlers = [...new Set(inlineHandlers(html).map(sha256))];
  const frames = options.frameSources ?? [];
  const directives = [
    "default-src 'none'",
    `script-src 'self' ${scripts.join(' ')}`.trimEnd(),
    handlers.length === 0 ? "script-src-attr 'none'" : `script-src-attr 'unsafe-hashes' ${handlers.join(' ')}`,
    // Inline styles are the page's own (a style attribute here and there); a style cannot run code.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "media-src 'self' blob:",
    frames.length === 0 ? "frame-src 'none'" : `frame-src ${frames.join(' ')}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  return directives.join('; ');
}

/** The page with its brand written on the root element, as nobel's server writes it (`data-brand`, 13.1). */
export function brandedPage(html: string, brand: string | undefined): string {
  if (brand === undefined) return html;
  if (!/^[a-z0-9-]{1,32}$/u.test(brand)) throw new Error(`not a usable brand name: ${brand}`);
  return html.replace('<html ', `<html data-brand="${brand}" `);
}

/**
 * What the page may frame: any one host below the stores' domain, with its scheme and port (a preview
 * lives at <token>--<store>.<stores domain>). Written the way the browser compares sources.
 */
export function previewFrameSource(urls: UrlConfig): string {
  const defaultPort = urls.scheme === 'https' ? 443 : 80;
  const port = urls.port === undefined || urls.port === defaultPort ? '' : `:${String(urls.port)}`;
  return `${urls.scheme}://*.${urls.storesDomain}${port}`;
}
