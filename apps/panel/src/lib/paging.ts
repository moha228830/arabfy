// "Show more" over a paged route: the API gives at most 100 rows a page, so the first `pages` pages are
// asked for and joined. `total` is the count the server says exists, so the button knows when to go away.
export const MOST_PER_PAGE = 100;

export interface Joined<T> {
  readonly items: readonly T[];
  readonly total: number;
}

export async function firstPages<T>(pages: number, fetchPage: (page: number, pageSize: number) => Promise<Joined<T>>): Promise<Joined<T>> {
  const items: T[] = [];
  let total = 0;
  for (let page = 1; page <= pages; page += 1) {
    const got = await fetchPage(page, MOST_PER_PAGE);
    items.push(...got.items);
    total = got.total;
    if (items.length >= total) break;
  }
  return { items, total };
}

export interface Cursored<T> {
  readonly items: readonly T[];
  readonly next?: string | undefined;
}

/** The first `pages` pages of a route paged by cursor, joined; `more` says whether the server holds another. */
export async function cursorPages<T>(pages: number, fetchPage: (cursor: string | undefined) => Promise<Cursored<T>>): Promise<{ readonly items: readonly T[]; readonly more: boolean }> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 1; page <= pages; page += 1) {
    const got = await fetchPage(cursor);
    items.push(...got.items);
    cursor = got.next;
    if (cursor === undefined) return { items, more: false };
  }
  return { items, more: true };
}
