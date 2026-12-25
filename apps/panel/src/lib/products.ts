// Every product a picker may offer: the list is paged by the server (200 a page at most), so the first pages
// are asked for and joined, up to `MOST_PRODUCTS`. `total` is what the store holds, so a screen can say when
// the picker shows only the first of them.
import type { Api } from '../api/api.ts';
import type { ProductSummary } from '../api/schemas.ts';

const PAGE = 200;
export const MOST_PRODUCTS = 1000;

export async function loadProducts(api: Api, storeId: string): Promise<{ readonly items: readonly ProductSummary[]; readonly total: number }> {
  const items: ProductSummary[] = [];
  let total = 0;
  let after: string | undefined;
  while (items.length < MOST_PRODUCTS) {
    const page = await api.products.list(storeId, { limit: PAGE, ...(after === undefined ? {} : { after }) });
    items.push(...page.items);
    total = page.total;
    if (page.next === null) break;
    after = page.next;
  }
  return { items, total };
}
