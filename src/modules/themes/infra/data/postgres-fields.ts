// Custom field values (spec 9.4) as the theme sees them. Products, collections
// and content entries keep them as jsonb, each value tagged with its type:
//   { "t": "text", "ar": "", "en": "" }   { "t": "number", "v": 1 }
//   { "t": "money", "v": "1500" }          { "t": "bool", "v": true }
//   { "t": "date" | "url", "v": "..." }    { "t": "image", "src", "alt_ar", "alt_en", "width", "height" }
//   { "t": "product" | "collection" | "entry", "id": "<uuid>" }
//   { "t": "list", "items": [ <any of the above but a list> ] }
// A reference is resolved against the views the render reads (published only, or with the AI's suggestions in a preview):
// to any other draft, an archived item or another store's it reads as nothing. A value that is not
// well formed is left out, never an error: a bad row must not break a page.
import type { Locale } from '../../domain/contract.ts';
import type { FieldValue, ImageView } from '../../domain/storefront-data.ts';
import { pickText } from './locale-text.ts';
import type { RenderSession } from './render-session.ts';
import { PUBLISHED_VIEWS, type DataViews } from './views.ts';

type Fields = Readonly<Record<string, FieldValue>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MINOR_UNITS = /^[0-9]{1,18}$/;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

interface RefIds {
  readonly product: Set<string>;
  readonly collection: Set<string>;
  readonly entry: Set<string>;
}

type RefKind = keyof RefIds;

function refKind(tag: unknown): RefKind | undefined {
  return tag === 'product' || tag === 'collection' || tag === 'entry' ? tag : undefined;
}

function addRef(ids: RefIds, value: unknown): void {
  if (!isRecord(value)) return;
  const kind = refKind(value['t']);
  const id = text(value['id']);
  if (kind !== undefined && id !== undefined && UUID.test(id)) ids[kind].add(id);
  const items: unknown = value['items'];
  if (value['t'] === 'list' && Array.isArray(items)) {
    const list: readonly unknown[] = items;
    for (const item of list) addRef(ids, item);
  }
}

function collectRefs(raws: readonly unknown[]): RefIds {
  const ids: RefIds = { product: new Set(), collection: new Set(), entry: new Set() };
  for (const raw of raws) if (isRecord(raw)) for (const value of Object.values(raw)) addRef(ids, value);
  return ids;
}

interface Resolved {
  readonly product: ReadonlyMap<string, string>;
  readonly collection: ReadonlyMap<string, string>;
  /** entry id -> the handle of its type */
  readonly entry: ReadonlyMap<string, string>;
}

async function lookup(session: RenderSession, ids: Set<string>, query: string): Promise<Map<string, string>> {
  if (ids.size === 0) return new Map();
  const r = await session.query<{ id: string; handle: string }>(query, [[...ids]]);
  return new Map(r.rows.map((row) => [row.id, row.handle]));
}

async function resolveRefs(session: RenderSession, ids: RefIds, views: DataViews): Promise<Resolved> {
  const [product, collection, entry] = await Promise.all([
    lookup(session, ids.product, `SELECT id, handle FROM ${views.products} WHERE id = ANY($1::uuid[])`),
    lookup(session, ids.collection, `SELECT id, handle FROM ${views.collections} WHERE id = ANY($1::uuid[])`),
    lookup(session, ids.entry, `SELECT id, type_handle AS handle FROM ${views.entries} WHERE id = ANY($1::uuid[])`),
  ]);
  return { product, collection, entry };
}

function image(value: Readonly<Record<string, unknown>>, locale: Locale): ImageView | undefined {
  const src = text(value['src']);
  const width = positiveInt(value['width']);
  const height = positiveInt(value['height']);
  if (src === undefined || src.trim() === '' || width === undefined || height === undefined) return undefined;
  return { src, alt: pickText(locale, text(value['alt_ar']), text(value['alt_en'])), width, height };
}

/** A list's items: each decoded as a single value, those that read as nothing (an unpublished reference) dropped. */
function decodeList(items: unknown, locale: Locale, currency: string, refs: Resolved): FieldValue {
  if (!Array.isArray(items)) return undefined;
  const list: readonly unknown[] = items;
  const kept: FieldValue[] = [];
  for (const item of list) {
    if (isRecord(item) && item['t'] === 'list') continue;
    const decoded = decodeValue(item, locale, currency, refs);
    if (decoded !== undefined) kept.push(decoded);
  }
  return kept;
}

function decodeValue(value: unknown, locale: Locale, currency: string, refs: Resolved): FieldValue {
  if (!isRecord(value)) return undefined;
  const tag = value['t'];
  const v = value['v'];
  switch (tag) {
    case 'text':
      return pickText(locale, text(value['ar']), text(value['en']));
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    case 'money':
      return typeof v === 'string' && MINOR_UNITS.test(v) ? { amount: v, currency } : undefined;
    case 'bool':
      return typeof v === 'boolean' ? v : undefined;
    case 'date':
    case 'url':
      return typeof v === 'string' ? v : undefined;
    case 'image':
      return image(value, locale);
    case 'list':
      return decodeList(value['items'], locale, currency, refs);
    case 'product':
    case 'collection': {
      const id = text(value['id']);
      const handle = id === undefined ? undefined : refs[tag].get(id);
      return handle === undefined ? undefined : { kind: tag, handle };
    }
    case 'entry': {
      const id = text(value['id']);
      const type = id === undefined ? undefined : refs.entry.get(id);
      return id === undefined || type === undefined ? undefined : { kind: 'entry', type, id };
    }
    default:
      return undefined;
  }
}

function decodeFields(raw: unknown, locale: Locale, currency: string, refs: Resolved): Fields {
  if (!isRecord(raw)) return {};
  const entries: [string, FieldValue][] = [];
  for (const [key, value] of Object.entries(raw)) {
    const decoded = decodeValue(value, locale, currency, refs);
    if (decoded !== undefined) entries.push([key, decoded]);
  }
  // fromEntries defines own properties, so a key like "__proto__" stays plain data.
  return Object.fromEntries(entries);
}

function usesMoney(raws: readonly unknown[]): boolean {
  return raws.some((raw) => isRecord(raw) && Object.values(raw).some((v) => isRecord(v) && v['t'] === 'money'));
}

export interface FieldDecoder {
  /** Decodes the raw jsonb of each item, in order, resolving every reference of the batch in one go. */
  decode(raws: readonly unknown[]): Promise<readonly Fields[]>;
}

/** `currency` is asked for only when some value is money. */
export function createFieldDecoder(session: RenderSession, locale: Locale, currency: () => Promise<string>, views: DataViews = PUBLISHED_VIEWS): FieldDecoder {
  return {
    async decode(raws) {
      const [refs, code] = await Promise.all([
        resolveRefs(session, collectRefs(raws), views),
        usesMoney(raws) ? currency() : Promise.resolve(''),
      ]);
      return raws.map((raw) => decodeFields(raw, locale, code, refs));
    },
  };
}
