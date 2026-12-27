// What a page sends about a visit (spec 18.11, TRF-4, TRF-6), cleaned: only these fields are read, each cut to a fixed
// length and to safe characters. Nothing here is a full address or a full referrer.

export const PAGE_TYPES = ['home', 'collection', 'product', 'cart', 'search', 'page'] as const;
export type PageType = (typeof PAGE_TYPES)[number];

export const UTM_MAX = 100;
export const HOST_MAX = 100;
export const BEACON_MAX_BYTES = 2048;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
/** Letters of any language, numbers and a few marks: no `@`, `<`, `&`, `=`, `/`, `?` or control characters. */
const UNSAFE = /[^\p{L}\p{M}\p{N} _.+|:-]+/gu;
const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/u;

export interface Beacon {
  readonly page: PageType;
  readonly subjectId: string | undefined;
  readonly referrerHost: string;
  readonly utmSource: string;
  readonly utmMedium: string;
  readonly utmCampaign: string;
}

export function cleanUtm(value: unknown): string {
  if (typeof value !== 'string') return '';
  // By code points, so a cut never halves a letter.
  return Array.from(value.slice(0, UTM_MAX * 2).replace(UNSAFE, ' ').replace(/\s+/gu, ' ').trim()).slice(0, UTM_MAX).join('').trim();
}

export function cleanHost(value: unknown): string {
  if (typeof value !== 'string') return '';
  const host = value.trim().toLowerCase().replace(/\.$/u, '').replace(/^www\./u, '');
  return host.length <= HOST_MAX && HOST.test(host) ? host : '';
}

/** The beacon of a page, or undefined when the body is not one. */
export function parseBeacon(body: string): Beacon | undefined {
  if (body.length > BEACON_MAX_BYTES) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const field = (name: string): unknown => Reflect.get(value, name);
  const page = PAGE_TYPES.find((type) => type === field('p'));
  if (page === undefined) return undefined;
  const id = field('i');
  return {
    page,
    subjectId: typeof id === 'string' && UUID.test(id) ? id : undefined,
    referrerHost: cleanHost(field('r')),
    utmSource: cleanUtm(field('s')).toLowerCase(),
    utmMedium: cleanUtm(field('m')).toLowerCase(),
    utmCampaign: cleanUtm(field('c')),
  };
}
