// Every string of the sample store in one language: the store data that b10
// must not judge (spec §11.5 b10: "the theme's own text, not store data").
import type { Locale } from '../../domain/contract.ts';
import { LIMITS } from '../../domain/contract.ts';
import { CONTENT_SEEDS, PAGE_SEEDS } from '../data/sample-data.ts';
import { openSampleStorefront } from '../data/sample-storefront.ts';

function strings(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    if (value.trim() !== '') into.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) strings(item, into);
  } else if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) strings(item, into);
  }
}

export async function sampleStrings(locale: Locale): Promise<string[]> {
  const opened = await openSampleStorefront(locale);
  const found = new Set<string>();
  try {
    const { data } = opened;
    const page = { page: 1, pageSize: LIMITS.itemsPerPage };
    strings(await data.shop(), found);
    for (let n = 1; ; n += 1) {
      const products = await data.allProducts({ ...page, page: n });
      strings(products.items, found);
      if (n * page.pageSize >= products.total) break;
    }
    strings((await data.collections(page)).items, found);
    for (const type of Object.keys(CONTENT_SEEDS)) strings((await data.contentEntries(type, page)).items, found);
    for (const seed of PAGE_SEEDS) strings(await data.page(seed.handle), found);
  } finally {
    await opened.close();
  }
  return [...found];
}

/** One expression matching any of the strings, longest first, so a long title is removed whole. */
export function removalPattern(texts: readonly string[]): RegExp | undefined {
  const usable = texts.filter((t) => t.length >= 2).toSorted((a, b) => b.length - a.length);
  if (usable.length === 0) return undefined;
  return new RegExp(usable.map((t) => t.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|'), 'gu');
}
