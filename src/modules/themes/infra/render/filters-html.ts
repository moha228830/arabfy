// Engine filters that build HTML or addresses (docs/spec/theme-liquid.md). They
// escape every input they put in a tag and return SafeHtml, so the engine's
// auto-escape leaves their own markup alone and nothing else.
import type { Context, FilterImplOptions } from 'liquidjs';
import { envOf } from './env.ts';
import { escapeHtml, escapeOnce, safeUrl, SafeHtml, stringifyValue } from './safe.ts';
import type { Obj } from './theme-files.ts';

interface FilterThis {
  readonly context: Context;
}

const MAX_PIXELS = 4096;

const isRecord = (value: unknown): value is Obj => typeof value === 'object' && value !== null;

/** liquidjs passes `name: value` filter arguments as `[name, value]` pairs. */
export function splitArgs(args: readonly unknown[]): { positional: unknown[]; named: Obj } {
  const positional: unknown[] = [];
  const named: Obj = {};
  for (const arg of args) {
    if (Array.isArray(arg) && arg.length === 2 && typeof arg[0] === 'string') named[arg[0]] = arg[1];
    else positional.push(arg);
  }
  return { positional, named };
}

/** What `image_url` returns: prints as the address, and carries the size `img_tag` needs. */
export class ImageRef {
  readonly src: string;
  readonly alt: string;
  readonly width: number | undefined;
  readonly height: number | undefined;

  constructor(src: string, alt: string, width: number | undefined, height: number | undefined) {
    this.src = src;
    this.alt = alt;
    this.width = width;
    this.height = height;
  }

  toString(): string {
    return this.src;
  }
}

const pixels = (value: unknown): number | undefined => {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.round(n), MAX_PIXELS) : undefined;
};

const numberOf = (value: unknown): number | undefined => (typeof value === 'number' && value > 0 ? value : undefined);

function imageUrl(value: unknown, ...args: unknown[]): ImageRef | string {
  const { named } = splitArgs(args);
  const src = typeof value === 'string' ? value : isRecord(value) && typeof value.src === 'string' ? value.src : undefined;
  if (src === undefined || safeUrl(src, false) === undefined) return '';
  const alt = isRecord(value) && typeof value.alt === 'string' ? value.alt : '';
  const natural = { w: isRecord(value) ? numberOf(value.width) : undefined, h: isRecord(value) ? numberOf(value.height) : undefined };
  const w = pixels(named.width);
  const h = pixels(named.height);
  const query = [w === undefined ? '' : `width=${w}`, h === undefined ? '' : `height=${h}`].filter((p) => p !== '').join('&');
  const url = query === '' ? src : `${src}${src.includes('?') ? '&' : '?'}${query}`;
  let width = w ?? natural.w;
  let height = h;
  if (height === undefined && natural.w !== undefined && natural.h !== undefined) {
    height = w === undefined ? natural.h : Math.round((natural.h * w) / natural.w);
  }
  if (w === undefined && h !== undefined && natural.w !== undefined && natural.h !== undefined) width = Math.round((natural.w * h) / natural.h);
  return new ImageRef(url, alt, width, height);
}

function imgTag(value: unknown, ...args: unknown[]): SafeHtml {
  const { positional, named } = splitArgs(args);
  const image = value instanceof ImageRef ? value : imageUrl(value);
  if (!(image instanceof ImageRef)) return new SafeHtml('');
  const alt = typeof positional[0] === 'string' ? positional[0] : image.alt;
  const attrs = [`src="${escapeHtml(image.src)}"`, `alt="${escapeHtml(alt)}"`];
  if (image.width !== undefined) attrs.push(`width="${image.width}"`);
  if (image.height !== undefined) attrs.push(`height="${image.height}"`);
  if (typeof named.class === 'string' && named.class !== '') attrs.push(`class="${escapeHtml(named.class)}"`);
  attrs.push('loading="lazy"');
  return new SafeHtml(`<img ${attrs.join(' ')}>`);
}

function linkTo(text: unknown, url: unknown, ...args: unknown[]): SafeHtml {
  const { named } = splitArgs(args);
  const label = text instanceof SafeHtml ? text.html : escapeHtml(stringifyValue(text));
  const href = typeof url === 'string' ? safeUrl(url, true) : undefined;
  if (href === undefined) return new SafeHtml(label);
  const cls = typeof named.class === 'string' && named.class !== '' ? ` class="${escapeHtml(named.class)}"` : '';
  return new SafeHtml(`<a href="${escapeHtml(href)}"${cls}>${label}</a>`);
}

function within(url: unknown, collection: unknown): string {
  const path = stringifyValue(url);
  const handle = typeof collection === 'string' ? collection : isRecord(collection) && typeof collection.handle === 'string' ? collection.handle : '';
  const product = /^\/products\/(.+)$/u.exec(path);
  return handle !== '' && product !== null ? `/collections/${encodeURIComponent(handle)}/products/${product[1] ?? ''}` : path;
}

function assetUrl(this: FilterThis, name: unknown): string {
  const segments = stringifyValue(name).split('/').filter((s) => s !== '' && s !== '.' && s !== '..');
  if (segments.length === 0) return '';
  const version = envOf(this.context).theme.themeVersionId;
  return `/assets/${encodeURIComponent(version)}/${segments.map(encodeURIComponent).join('/')}`;
}

const tag = (open: string, close: string) => (value: unknown): SafeHtml => {
  const url = safeUrl(stringifyValue(value), false);
  return new SafeHtml(url === undefined ? '' : `${open}${escapeHtml(url)}${close}`);
};

const PAGINATION_LABELS = { ar: { prev: 'السابق', next: 'التالي' }, en: { prev: 'Previous', next: 'Next' } } as const;

function pageLink(entry: unknown, rel: string, label: string): string {
  if (!isRecord(entry) || typeof entry.url !== 'string') return '';
  return `<a href="${escapeHtml(entry.url)}" rel="${rel}">${escapeHtml(label)}</a>`;
}

function defaultPagination(this: FilterThis, value: unknown): SafeHtml {
  if (!isRecord(value)) return new SafeHtml('');
  const labels = PAGINATION_LABELS[envOf(this.context).request.locale];
  const parts = Array.isArray(value.parts) ? value.parts : [];
  const items = parts.map((part: unknown) => {
    if (!isRecord(part)) return '';
    const title = escapeHtml(stringifyValue(part.title));
    if (part.current === true) return `<span aria-current="page">${title}</span>`;
    if (part.is_link === true && typeof part.url === 'string') return `<a href="${escapeHtml(part.url)}">${title}</a>`;
    return `<span>${title}</span>`;
  });
  return new SafeHtml([pageLink(value.previous, 'prev', labels.prev), ...items, pageLink(value.next, 'next', labels.next)].join(''));
}

function newlineToBr(value: unknown): SafeHtml {
  const text = value instanceof SafeHtml ? value.html : escapeHtml(stringifyValue(value));
  return new SafeHtml(text.replace(/\r?\n/gu, '<br />\n'));
}

export const HTML_FILTERS: Readonly<Record<string, FilterImplOptions>> = {
  image_url: imageUrl,
  img_tag: imgTag,
  link_to: linkTo,
  within,
  asset_url: assetUrl,
  stylesheet_tag: tag('<link rel="stylesheet" href="', '">'),
  script_tag: tag('<script src="', '" defer></script>'),
  default_pagination: defaultPagination,
  // The standard escapes return SafeHtml so the auto-escape does not escape them twice.
  escape: (value: unknown): SafeHtml => new SafeHtml(escapeHtml(stringifyValue(value))),
  escape_once: (value: unknown): SafeHtml => new SafeHtml(escapeOnce(stringifyValue(value))),
  newline_to_br: newlineToBr,
};
