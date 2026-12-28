// The statements of one store's reviews, on the transaction the repository opened.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { OwnReview, ReviewRow, ReviewsTx } from '../application/ports.ts';
import type { PublishMode, ReviewStatus } from '../domain/review.ts';

interface ReviewSql {
  readonly id: string;
  readonly order_line_id: string;
  readonly product_id: string;
  readonly rating: number;
  readonly title: string;
  readonly body: string;
  readonly author: string;
  readonly status: ReviewStatus;
  readonly reply: string;
  readonly created_at: Date;
  readonly photos: readonly string[];
}

const PHOTOS = sql`coalesce((SELECT array_agg(p.src ORDER BY p.position) FROM review_photos p WHERE p.store_id = r.store_id AND p.review_id = r.id), '{}') AS photos`;

const own = (r: ReviewSql): OwnReview => ({ id: r.id, lineId: r.order_line_id, rating: r.rating, title: r.title, body: r.body, author: r.author, status: r.status, photos: r.photos });

export function reviewsTx(tx: Tx, storeId: string): ReviewsTx {
  const changed = async (query: ReturnType<typeof sql>): Promise<boolean> => ((await query.execute(tx)).rows.length > 0);
  /** Queues the files the review's upload made, then forgets the photos. */
  const dropPhotos = async (reviewId: string): Promise<void> => {
    await sql`INSERT INTO review_photo_purge (store_id, media_id) SELECT store_id, media_id FROM review_photos WHERE store_id = ${storeId} AND review_id = ${reviewId} AND owned ON CONFLICT DO NOTHING`.execute(tx);
    await sql`DELETE FROM review_photos WHERE store_id = ${storeId} AND review_id = ${reviewId}`.execute(tx);
  };
  return {
    async settings() {
      const r = await sql<{ publish_mode: PublishMode; blocked_words: string[]; invites: boolean }>`SELECT publish_mode, blocked_words, invites FROM review_settings WHERE store_id = ${storeId}`.execute(tx);
      const row = r.rows[0];
      return { publishMode: row?.publish_mode ?? 'hold', blockedWords: row?.blocked_words ?? [], invites: row?.invites ?? true };
    },
    async saveSettings(s, at) {
      await sql`
        INSERT INTO review_settings (store_id, publish_mode, blocked_words, invites, updated_at) VALUES (${storeId}, ${s.publishMode}, ${[...s.blockedWords]}::text[], ${s.invites}, ${at})
        ON CONFLICT (store_id) DO UPDATE SET publish_mode = EXCLUDED.publish_mode, blocked_words = EXCLUDED.blocked_words, invites = EXCLUDED.invites, updated_at = EXCLUDED.updated_at`.execute(tx);
    },

    async orderIdOfToken(token) {
      const r = await sql<{ id: string }>`SELECT id FROM orders WHERE store_id = ${storeId} AND tracking_token = ${token}`.execute(tx);
      return r.rows[0]?.id;
    },
    async orderFacts(orderId) {
      const order = await sql<{ contact_name: string; delivered: boolean }>`SELECT contact_name, fulfilment_status = 'delivered' AS delivered FROM orders WHERE store_id = ${storeId} AND id = ${orderId}`.execute(tx);
      const head = order.rows[0];
      if (head === undefined) return undefined;
      const lines = await sql<{ id: string; product_id: string; title_ar: string; title_en: string }>`
        SELECT id, product_id, title_ar, title_en FROM order_lines WHERE store_id = ${storeId} AND order_id = ${orderId} ORDER BY position`.execute(tx);
      return { delivered: head.delivered, name: head.contact_name, lines: lines.rows.map((l) => ({ lineId: l.id, productId: l.product_id, titleAr: l.title_ar, titleEn: l.title_en })) };
    },
    async link(orderId) {
      const r = await sql<{ secret: string; expires_at: Date; submissions: number }>`SELECT secret, expires_at, submissions FROM review_links WHERE store_id = ${storeId} AND order_id = ${orderId} FOR UPDATE`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { orderId, secret: row.secret, expiresAt: row.expires_at, submissions: row.submissions };
    },
    async ensureLink(orderId, secret, expiresAt, at) {
      await sql`INSERT INTO review_links (store_id, order_id, secret, expires_at, created_at) VALUES (${storeId}, ${orderId}, ${secret}, ${expiresAt}, ${at}) ON CONFLICT DO NOTHING`.execute(tx);
      const r = await sql<{ secret: string; expires_at: Date; submissions: number }>`SELECT secret, expires_at, submissions FROM review_links WHERE store_id = ${storeId} AND order_id = ${orderId}`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) throw new Error('the review link was not kept');
      return { orderId, secret: row.secret, expiresAt: row.expires_at, submissions: row.submissions };
    },
    async countSubmission(orderId) {
      await sql`UPDATE review_links SET submissions = submissions + 1 WHERE store_id = ${storeId} AND order_id = ${orderId}`.execute(tx);
    },
    async ownReviews(orderId) {
      const r = await sql<ReviewSql>`SELECT r.*, ${PHOTOS} FROM product_reviews r WHERE r.store_id = ${storeId} AND r.order_id = ${orderId}`.execute(tx);
      return r.rows.map(own);
    },
    async saveReview(review) {
      const saved = await sql<{ id: string }>`
        INSERT INTO product_reviews AS r (store_id, id, order_id, order_line_id, product_id, rating, title, body, author, status, created_at, updated_at)
        VALUES (${storeId}, ${review.id}, ${review.orderId}, ${review.lineId}, ${review.productId}, ${review.rating}, ${review.title}, ${review.body}, ${review.author}, ${review.status}, ${review.at}, ${review.at})
        ON CONFLICT (store_id, order_line_id) DO UPDATE SET rating = EXCLUDED.rating, title = EXCLUDED.title, body = EXCLUDED.body, author = EXCLUDED.author, status = EXCLUDED.status, updated_at = EXCLUDED.updated_at
          WHERE r.status IN ('pending', 'approved')
        RETURNING id`.execute(tx);
      const id = saved.rows[0]?.id;
      if (id === undefined || review.photos === undefined) return;
      await dropPhotos(id);
      for (const [position, photo] of review.photos.entries()) {
        await sql`INSERT INTO review_photos (store_id, review_id, position, media_id, src, owned) VALUES (${storeId}, ${id}, ${position}, ${photo.mediaId}, ${photo.src}, ${photo.owned})`.execute(tx);
      }
    },

    async list({ status, limit, offset }) {
      const wanted = status === undefined ? sql`r.status <> 'deleted'` : sql`r.status = ${status}`;
      const r = await sql<ReviewSql & { number: string; product_ar: string; product_en: string }>`
        SELECT r.*, o.number::text AS number, l.title_ar AS product_ar, l.title_en AS product_en, ${PHOTOS}
          FROM product_reviews r
          JOIN orders o ON o.store_id = r.store_id AND o.id = r.order_id
          JOIN order_lines l ON l.store_id = r.store_id AND l.id = r.order_line_id
         WHERE r.store_id = ${storeId} AND ${wanted}
         ORDER BY r.created_at DESC, r.id LIMIT ${limit} OFFSET ${offset}`.execute(tx);
      const count = await sql<{ n: string }>`SELECT count(*)::text AS n FROM product_reviews r WHERE r.store_id = ${storeId} AND ${wanted}`.execute(tx);
      const items: ReviewRow[] = r.rows.map((row) => ({ id: row.id, productId: row.product_id, productTitleAr: row.product_ar, productTitleEn: row.product_en, orderNumber: Number(row.number), rating: row.rating, title: row.title, body: row.body, author: row.author, status: row.status, reply: row.reply, photos: row.photos, createdAt: row.created_at }));
      return { items, total: Number(count.rows[0]?.n ?? 0) };
    },
    setStatus: (reviewId, status, at) => changed(sql`UPDATE product_reviews SET status = ${status}, updated_at = ${at} WHERE store_id = ${storeId} AND id = ${reviewId} AND status <> 'deleted' RETURNING id`),
    async remove(reviewId, at) {
      const gone = await changed(sql`UPDATE product_reviews SET status = 'deleted', title = '', body = '', author = '', reply = '', replied_at = NULL, updated_at = ${at} WHERE store_id = ${storeId} AND id = ${reviewId} AND status <> 'deleted' RETURNING id`);
      if (gone) await dropPhotos(reviewId);
      return gone;
    },
    async reply(reviewId, text, at) {
      if (await changed(sql`UPDATE product_reviews SET reply = ${text}, replied_at = ${at}, updated_at = ${at} WHERE store_id = ${storeId} AND id = ${reviewId} AND status <> 'deleted' AND reply = '' RETURNING id`)) return 'ok';
      return (await changed(sql`SELECT id FROM product_reviews WHERE store_id = ${storeId} AND id = ${reviewId} AND status <> 'deleted'`)) ? 'already' : 'missing';
    },

    async deliveredToInvite(since, limit) {
      const r = await sql<{ id: string; number: string; contact_email: string; language: string }>`
        SELECT o.id, o.number::text AS number, o.contact_email, o.language FROM orders o
         WHERE o.store_id = ${storeId} AND o.fulfilment_status = 'delivered'
           AND EXISTS (SELECT 1 FROM order_status_history h WHERE h.store_id = o.store_id AND h.order_id = o.id AND h.machine = 'fulfilment' AND h.to_status = 'delivered' AND h.at >= ${since})
           AND NOT EXISTS (SELECT 1 FROM review_links k WHERE k.store_id = o.store_id AND k.order_id = o.id AND k.invited_at IS NOT NULL)
         ORDER BY o.number LIMIT ${limit}`.execute(tx);
      return r.rows.map((o) => ({ orderId: o.id, number: Number(o.number), email: o.contact_email, language: o.language === 'en' ? ('en' as const) : ('ar' as const) }));
    },
    async markInvited(orderId, at) {
      await sql`UPDATE review_links SET invited_at = ${at} WHERE store_id = ${storeId} AND order_id = ${orderId}`.execute(tx);
    },
    async purgeQueue(limit) {
      const r = await sql<{ media_id: string }>`
        SELECT q.media_id FROM review_photo_purge q WHERE q.store_id = ${storeId}
           AND NOT EXISTS (SELECT 1 FROM review_photos p WHERE p.store_id = q.store_id AND p.media_id = q.media_id) LIMIT ${limit}`.execute(tx);
      return r.rows.map((x) => x.media_id);
    },
    async dequeuePurge(mediaId) {
      await sql`DELETE FROM review_photo_purge WHERE store_id = ${storeId} AND media_id = ${mediaId}`.execute(tx);
    },
  };
}
