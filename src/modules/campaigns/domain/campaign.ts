// What a campaign is (spec 18.15, CMP): its blocks and their limits, and the pace of sending. Pure.
import { AppError } from '../../../kernel/errors.ts';

export const RATE_PER_MINUTE = 100;
export const DAILY_LIMIT: Readonly<Record<'starter' | 'growth' | 'scale', number>> = { starter: 500, growth: 5000, scale: 20_000 };
export const ATTEMPTS_MAX = 5;
/** A row left «sending» longer than this has an unknown outcome: it is failed, never sent again. */
export const CLAIM_HOLD_MS = 10 * 60 * 1000;
export const BLOCKS_MAX = 20;
export const PRODUCTS_PER_BLOCK = 8;
export const SUBJECT_MAX = 150;
export const HEADING_MAX = 150;
export const TEXT_MAX = 3000;

export type Language = 'ar' | 'en';
export type CampaignStatus = 'draft' | 'scheduled' | 'sending' | 'paused' | 'finished';

export type Block =
  | { readonly type: 'heading'; readonly text: string }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mediaId: string; readonly alt: string }
  | { readonly type: 'button'; readonly label: string; readonly path: string }
  | { readonly type: 'products'; readonly productIds: readonly string[] };

export interface Version {
  readonly subject: string;
  readonly blocks: readonly Block[];
}

export type Content = Partial<Readonly<Record<Language, Version>>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const invalid = (): AppError => new AppError('invalid', 'campaigns.content_invalid');

function text(value: unknown, max: number): string {
  if (typeof value !== 'string') throw invalid();
  const clean = value.replaceAll('\r\n', '\n').trim();
  if (clean === '' || clean.length > max) throw invalid();
  return clean;
}

const id = (value: unknown): string => {
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid();
  return value.toLowerCase();
};

/** A path on the store's own site: never another host. */
function storePath(value: unknown): string {
  if (typeof value !== 'string' || !/^\/(?!\/)[^\\\s]{0,200}$/u.test(value)) throw invalid();
  return value;
}

const field = (raw: unknown, key: string): unknown => {
  const value: unknown = typeof raw === 'object' && raw !== null ? Reflect.get(raw, key) : undefined;
  return value;
};

function blockOf(raw: unknown): Block {
  switch (field(raw, 'type')) {
    case 'heading':
      return { type: 'heading', text: text(field(raw, 'text'), HEADING_MAX) };
    case 'text':
      return { type: 'text', text: text(field(raw, 'text'), TEXT_MAX) };
    case 'image':
      {
      const alt = field(raw, 'alt');
      return { type: 'image', mediaId: id(field(raw, 'mediaId')), alt: typeof alt === 'string' ? alt.slice(0, 200) : '' };
    }
    case 'button':
      return { type: 'button', label: text(field(raw, 'label'), 60), path: storePath(field(raw, 'path')) };
    case 'products': {
      const list = field(raw, 'productIds');
      if (!Array.isArray(list) || list.length === 0 || list.length > PRODUCTS_PER_BLOCK) throw invalid();
      return { type: 'products', productIds: list.map(id) };
    }
    default:
      throw invalid();
  }
}

export function cleanContent(raw: unknown): Content {
  const out: Partial<Record<Language, Version>> = {};
  for (const language of ['ar', 'en'] as const) {
    const given = field(raw, language);
    if (given === undefined || given === null) continue;
    const blocks = field(given, 'blocks');
    if (!Array.isArray(blocks) || blocks.length === 0 || blocks.length > BLOCKS_MAX) throw invalid();
    out[language] = { subject: text(field(given, 'subject'), SUBJECT_MAX), blocks: blocks.map(blockOf) };
  }
  if (out.ar === undefined && out.en === undefined) throw invalid();
  return out;
}

/** The customer's own language when the campaign is written in it, else the one it is written in. */
export function versionFor(content: Content, language: Language): { readonly language: Language; readonly version: Version } {
  const other: Language = language === 'ar' ? 'en' : 'ar';
  const own = content[language];
  if (own !== undefined) return { language, version: own };
  const fallback = content[other];
  if (fallback === undefined) throw invalid();
  return { language: other, version: fallback };
}

export function productIdsOf(version: Version): readonly string[] {
  return version.blocks.flatMap((b) => (b.type === 'products' ? b.productIds : []));
}

export function mediaIdsOf(version: Version): readonly string[] {
  return version.blocks.flatMap((b) => (b.type === 'image' ? [b.mediaId] : []));
}

export function utmUrl(storeOrigin: string, path: string, campaignId: string): string {
  const url = new URL(path, storeOrigin);
  url.searchParams.set('utm_source', 'arabfy');
  url.searchParams.set('utm_medium', 'email');
  url.searchParams.set('utm_campaign', campaignId);
  return url.href;
}

export function retryDelayMs(attempts: number): number {
  return Math.min(60_000 * 2 ** Math.max(attempts - 1, 0), 60 * 60 * 1000);
}
