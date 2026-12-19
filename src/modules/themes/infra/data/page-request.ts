// Turns whatever a template asked for into a page the data source can serve:
// 1-based, at most LIMITS.itemsPerPage items (spec 11.3, 11.6).
import { LIMITS } from '../../domain/contract.ts';
import type { PageRequest, Paginated } from '../../domain/storefront-data.ts';

// A page this far in is empty for any real store; the cap only keeps OFFSET sane.
const MAX_PAGE = 1_000_000;

export interface ClampedPage {
  readonly page: number;
  readonly pageSize: number;
  readonly offset: number;
}

export function clampPage(request: PageRequest): ClampedPage {
  const pageSize = Number.isFinite(request.pageSize)
    ? Math.min(LIMITS.itemsPerPage, Math.max(1, Math.trunc(request.pageSize)))
    : LIMITS.itemsPerPage;
  const page = Number.isFinite(request.page) ? Math.min(MAX_PAGE, Math.max(1, Math.trunc(request.page))) : 1;
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function paginated<T>(clamped: ClampedPage, items: readonly T[], total: number): Paginated<T> {
  return { items, page: clamped.page, pageSize: clamped.pageSize, total };
}

export function emptyPage<T>(request: PageRequest): Paginated<T> {
  return paginated(clampPage(request), [], 0);
}
