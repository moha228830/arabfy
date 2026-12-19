// The pages the gate renders (spec §11.5 b6): every required template, once
// for each situation that changes how it renders (a sale, a sold-out product,
// a second page of results, an empty search), plus each extra page template a
// theme uses. The sample store's handles are known; a real store's are looked
// up through a function the caller supplies.
import { REQUIRED_TEMPLATES } from '../../domain/contract.ts';
import type { PageTarget, PageTargets } from '../../application/gate/types.ts';
import { COLLECTION_SEEDS, PAGE_SEEDS } from '../data/sample-data.ts';
import { PRODUCT_SEEDS } from '../data/sample-products.ts';

const NO_QUERY: Readonly<Record<string, string>> = {};

function firstActive(match: (p: (typeof PRODUCT_SEEDS)[number]) => boolean): string | undefined {
  return PRODUCT_SEEDS.find((p) => p.status === 'active' && match(p))?.handle;
}

function sampleBase(): PageTarget[] {
  const available = firstActive((p) => p.out === 'none' && p.kind === 'sized' && !p.sale) ?? 'missing';
  const sale = firstActive((p) => p.sale && p.out === 'none');
  const soldOut = firstActive((p) => p.out === 'all');
  const single = firstActive((p) => p.kind === 'single' && p.out === 'none');
  const product = (handle: string, purchasable: boolean): PageTarget => ({ template: 'product', path: `/products/${handle}`, handle, query: NO_QUERY, purchasable });
  const collection = COLLECTION_SEEDS[0]?.handle ?? 'missing';
  return [
    { template: 'index', path: '/', handle: undefined, query: NO_QUERY },
    product(available, true),
    ...[sale, soldOut, single].flatMap((handle) => (handle === undefined ? [] : [product(handle, false)])),
    { template: 'collection', path: `/collections/${collection}`, handle: collection, query: NO_QUERY },
    { template: 'collection', path: '/collections/all', handle: 'all', query: { page: '2' } },
    { template: 'cart', path: '/cart', handle: undefined, query: NO_QUERY },
    { template: 'page', path: `/pages/${PAGE_SEEDS[0]?.handle ?? 'about'}`, handle: PAGE_SEEDS[0]?.handle ?? 'about', query: NO_QUERY },
    { template: 'search', path: '/search', handle: undefined, query: { q: 'sku' } },
    { template: 'search', path: '/search', handle: undefined, query: NO_QUERY },
    { template: '404', path: '/nothing-here', handle: undefined, query: NO_QUERY },
  ];
}

/** `page.about` renders like `page`, with the other template's file. */
function withExtras(base: readonly PageTarget[], extras: readonly string[]): PageTarget[] {
  const out = [...base];
  for (const name of extras) {
    const kind = name.split('.')[0] ?? '';
    const model = base.find((t) => t.template === kind);
    if (model !== undefined) out.push({ ...model, template: name, purchasable: false });
  }
  return out;
}

export interface PageTargetOptions {
  /** The store's real pages: a product handle, a collection handle, a page handle. */
  readonly store?: ((storeId: string) => Promise<readonly PageTarget[]>) | undefined;
}

export function createPageTargets(options: PageTargetOptions = {}): PageTargets {
  return {
    sample: (extras) => withExtras(sampleBase(), extras),
    store: async (storeId, extras) => {
      // Without a lookup, handle-less requests still show how each template copes with "nothing to show".
      const base = options.store === undefined ? REQUIRED_TEMPLATES.map((template): PageTarget => ({ template, path: `/${template}`, handle: undefined, query: NO_QUERY })) : await options.store(storeId);
      return withExtras(base, extras);
    },
  };
}
