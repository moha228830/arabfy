// One page of a product's approved reviews, newest first, from the public view (spec 18.15).
import type { PageRequest, Paginated, ReviewView } from '../../domain/storefront-data.ts';
import type { RenderSession } from './render-session.ts';
import type { DataViews } from './views.ts';

interface Row {
  readonly id: string;
  readonly rating: number;
  readonly title: string;
  readonly body: string;
  readonly author: string;
  readonly reply: string;
  readonly date: string;
  readonly photos: string[];
  readonly total: number;
}

export async function reviewPage(session: RenderSession, views: DataViews, productId: string, request: PageRequest): Promise<Paginated<ReviewView>> {
  const pageSize = Math.min(Math.max(Math.trunc(request.pageSize), 1), 48);
  const page = Math.min(Math.max(Math.trunc(request.page), 1), 500);
  const r = await session.query<Row>(
    `SELECT id, rating, title, body, author, reply, to_char(created_at, 'YYYY-MM-DD') AS date, photos, count(*) OVER ()::int AS total
       FROM ${views.reviews} WHERE product_id = $1::uuid ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`,
    [productId, pageSize, (page - 1) * pageSize],
  );
  const total = r.rows[0]?.total ?? 0;
  return { items: r.rows.map(({ total: _total, ...row }) => row), total, page, pageSize };
}
