// The statements of one store's campaigns, on the transaction the repository opened.
import { sql, type RawBuilder } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { newId } from '../../../kernel/ids.ts';
import type { Campaign, CampaignsTx, Claimed } from '../application/ports.ts';
import type { CampaignStatus, Content, Language } from '../domain/campaign.ts';
import type { ProductCard } from '../domain/render.ts';
import type { CampaignData } from './postgres-campaigns.ts';

interface Row {
  readonly id: string;
  readonly name: string;
  readonly segment_id: string | null;
  readonly content: Content;
  readonly status: CampaignStatus;
  readonly scheduled_at: Date | null;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
  readonly created_at: Date;
}

const campaignOf = (r: Row): Campaign => ({ id: r.id, name: r.name, segmentId: r.segment_id, content: r.content, status: r.status, scheduledAt: r.scheduled_at, startedAt: r.started_at, finishedAt: r.finished_at, createdAt: r.created_at });

export function campaignsTx(tx: Tx, storeId: string, data: CampaignData): CampaignsTx {
  const hit = async (query: RawBuilder<unknown>): Promise<boolean> => (await query.execute(tx)).rows.length > 0;

  /** Who a campaign goes to: said yes, has an address, is not erased, and is in the segment when there is one. */
  async function audience(segmentId: string | null): Promise<RawBuilder<unknown>> {
    const condition = segmentId === null ? sql`true` : await data.segmentCondition(tx, storeId, segmentId);
    // A segment deleted meanwhile is nobody, never everybody.
    return sql`FROM customers c ${data.statsJoin}
      WHERE c.store_id = ${storeId} AND c.marketing_consent = 'yes' AND c.email <> '' AND c.erased_at IS NULL AND (${condition ?? sql`false`})`;
  }

  return {
    async list() {
      const r = await sql<Row>`SELECT * FROM campaigns WHERE store_id = ${storeId} ORDER BY created_at DESC, id LIMIT 200`.execute(tx);
      return r.rows.map(campaignOf);
    },
    async find(campaignId) {
      const r = await sql<Row>`SELECT * FROM campaigns WHERE store_id = ${storeId} AND id = ${campaignId}`.execute(tx);
      return r.rows[0] === undefined ? undefined : campaignOf(r.rows[0]);
    },
    async insert(c) {
      await sql`INSERT INTO campaigns (store_id, id, name, segment_id, content, created_at, updated_at) VALUES (${storeId}, ${c.id}, ${c.name}, ${c.segmentId}, ${JSON.stringify(c.content)}::jsonb, ${c.at}, ${c.at})`.execute(tx);
    },
    update: (campaignId, c) => hit(sql`UPDATE campaigns SET name = ${c.name}, segment_id = ${c.segmentId}, content = ${JSON.stringify(c.content)}::jsonb, updated_at = ${c.at} WHERE store_id = ${storeId} AND id = ${campaignId} AND status = 'draft' RETURNING id`),
    remove: (campaignId) => hit(sql`DELETE FROM campaigns WHERE store_id = ${storeId} AND id = ${campaignId} AND status = 'draft' RETURNING id`),
    segmentExists: (segmentId) => hit(sql`SELECT id FROM customer_segments WHERE store_id = ${storeId} AND id = ${segmentId}`),
    move: (campaignId, from, to, fields) =>
      hit(sql`
        UPDATE campaigns SET status = ${to}, updated_at = ${fields.at}, scheduled_at = coalesce(${fields.scheduledAt ?? null}::timestamptz, scheduled_at),
               started_at = CASE WHEN ${to} = 'sending' THEN coalesce(started_at, ${fields.at}::timestamptz) ELSE started_at END
         WHERE store_id = ${storeId} AND id = ${campaignId} AND status = ANY(${from as string[]}::text[]) RETURNING id`),
    async due(at) {
      const r = await sql<{ id: string; segment_id: string | null }>`SELECT id, segment_id FROM campaigns WHERE store_id = ${storeId} AND status = 'scheduled' AND scheduled_at <= ${at} FOR UPDATE SKIP LOCKED`.execute(tx);
      return r.rows.map((x) => ({ id: x.id, segmentId: x.segment_id }));
    },
    async addRecipients(campaignId, segmentId, token, at) {
      const from = await audience(segmentId);
      const people = await sql<{ id: string; email: string; language: string }>`SELECT c.id, c.email, c.language ${from}`.execute(tx);
      if (people.rows.length === 0) return 0;
      const rows = people.rows.map((p) => ({ id: newId(), customer_id: p.id, email: p.email, language: p.language === 'en' ? 'en' : 'ar', token: token() }));
      const added = await sql`
        INSERT INTO campaign_recipients (store_id, id, campaign_id, customer_id, email, language, token, next_at)
        SELECT ${storeId}, x.id, ${campaignId}, x.customer_id, x.email, x.language, x.token, ${at}
          FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(id uuid, customer_id uuid, email text, language text, token text)
        ON CONFLICT (store_id, campaign_id, customer_id) DO NOTHING RETURNING id`.execute(tx);
      return added.rows.length;
    },
    async audienceSize(segmentId) {
      const from = await audience(segmentId);
      const r = await sql<{ n: string }>`SELECT count(*)::text AS n ${from}`.execute(tx);
      return Number(r.rows[0]?.n ?? 0);
    },

    async results(campaignId) {
      const sent = await sql<{ recipients: string; sent: string; failed: string; unsubscribed: string }>`
        SELECT count(*)::text AS recipients, count(sent_at)::text AS sent, count(*) FILTER (WHERE status = 'failed')::text AS failed, count(*) FILTER (WHERE status = 'unsubscribed')::text AS unsubscribed
          FROM campaign_recipients WHERE store_id = ${storeId} AND campaign_id = ${campaignId}`.execute(tx);
      // The traffic rollup keys a campaign with its source and medium, tab between them (spec 18.11).
      const key = `${campaignId}\tarabfy\temail`;
      const visits = await sql<{ n: string }>`SELECT coalesce(sum(sessions), 0)::text AS n FROM traffic_hourly WHERE store_id = ${storeId} AND dim = 'campaign' AND key = ${key}`.execute(tx);
      const money = await sql<{ orders: string; revenue: string; currency: string }>`
        SELECT count(*)::text AS orders, coalesce(sum(o.total_minor), 0)::text AS revenue, (SELECT currency FROM current_store()) AS currency
          FROM campaign_orders co JOIN orders o ON o.store_id = co.store_id AND o.id = co.order_id
         WHERE co.store_id = ${storeId} AND co.campaign_id = ${campaignId} AND o.status NOT IN ('rejected', 'expired', 'cancelled')`.execute(tx);
      const s = sent.rows[0];
      return {
        recipients: Number(s?.recipients ?? 0),
        sent: Number(s?.sent ?? 0),
        failed: Number(s?.failed ?? 0),
        unsubscribed: Number(s?.unsubscribed ?? 0),
        clicks: Number(visits.rows[0]?.n ?? 0),
        orders: Number(money.rows[0]?.orders ?? 0),
        revenueMinor: money.rows[0]?.revenue ?? '0',
        currency: money.rows[0]?.currency ?? '',
      };
    },

    async claim(at, limits) {
      // One claimer of a store at a time: what is counted below cannot move under it.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`campaigns:${storeId}`}, 0))`.execute(tx);
      const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
      const used = await sql<{ minute: string; day: string }>`
        SELECT count(*) FILTER (WHERE claimed_at > ${new Date(at.getTime() - 60_000)})::text AS minute, count(*) FILTER (WHERE claimed_at >= ${day})::text AS day
          FROM campaign_recipients WHERE store_id = ${storeId} AND claimed_at >= ${new Date(Math.min(day.getTime(), at.getTime() - 60_000))}`.execute(tx);
      const allowance = Math.min(limits.perMinute - Number(used.rows[0]?.minute ?? 0), limits.perDay - Number(used.rows[0]?.day ?? 0));
      // Whoever stopped consenting since they were listed is not written to.
      await sql`
        UPDATE campaign_recipients r SET status = 'unsubscribed', reason = 'no_consent'
          FROM customers c, campaigns k
         WHERE r.store_id = ${storeId} AND r.status = 'queued' AND k.store_id = r.store_id AND k.id = r.campaign_id AND k.status = 'sending'
           AND c.store_id = r.store_id AND c.id = r.customer_id AND (c.marketing_consent <> 'yes' OR c.email = '')`.execute(tx);
      if (allowance <= 0) return [];
      const r = await sql<{ id: string; campaign_id: string; email: string; language: Language; token: string; attempts: number; content: Content }>`
        WITH due AS (
          SELECT r.id FROM campaign_recipients r JOIN campaigns k ON k.store_id = r.store_id AND k.id = r.campaign_id
           WHERE r.store_id = ${storeId} AND r.status = 'queued' AND k.status = 'sending' AND r.next_at <= ${at}
           ORDER BY r.next_at, r.id LIMIT ${allowance} FOR UPDATE OF r SKIP LOCKED
        ), claimed AS (
          UPDATE campaign_recipients r SET status = 'sending', claimed_at = ${at}, attempts = r.attempts + 1
            FROM due WHERE r.store_id = ${storeId} AND r.id = due.id
          RETURNING r.id, r.campaign_id, r.email, r.language, r.token, r.attempts
        )
        SELECT claimed.*, k.content FROM claimed JOIN campaigns k ON k.store_id = ${storeId} AND k.id = claimed.campaign_id`.execute(tx);
      return r.rows.map((x): Claimed => ({ recipientId: x.id, campaignId: x.campaign_id, email: x.email, language: x.language, token: x.token, attempts: x.attempts, content: x.content }));
    },
    async failStale(before) {
      const r = await sql`UPDATE campaign_recipients SET status = 'failed', reason = 'outcome_unknown' WHERE store_id = ${storeId} AND status = 'sending' AND claimed_at < ${before} RETURNING id`.execute(tx);
      return r.rows.length;
    },
    async sent(recipientId, at) {
      // An unsubscribe that arrived while the mail was going keeps its word; the mail still counts as sent.
      await sql`UPDATE campaign_recipients SET status = CASE WHEN status = 'unsubscribed' THEN status ELSE 'sent' END, sent_at = ${at}, reason = '' WHERE store_id = ${storeId} AND id = ${recipientId}`.execute(tx);
    },
    async retry(recipientId, nextAt, reason) {
      await sql`UPDATE campaign_recipients SET status = 'queued', next_at = ${nextAt}, reason = ${reason} WHERE store_id = ${storeId} AND id = ${recipientId} AND status = 'sending'`.execute(tx);
    },
    async failed(recipientId, reason) {
      await sql`UPDATE campaign_recipients SET status = 'failed', reason = ${reason} WHERE store_id = ${storeId} AND id = ${recipientId} AND status = 'sending'`.execute(tx);
    },
    async finishDone(at) {
      await sql`
        UPDATE campaigns k SET status = 'finished', finished_at = ${at}, updated_at = ${at}
         WHERE k.store_id = ${storeId} AND k.status = 'sending'
           AND NOT EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.store_id = k.store_id AND r.campaign_id = k.id AND r.status IN ('queued', 'sending'))`.execute(tx);
    },

    async mailFacts(mediaIds, productIds, language) {
      const images = new Map<string, string>();
      if (mediaIds.length > 0) {
        const r = await sql<{ id: string; content_type: string }>`SELECT id, content_type FROM media_objects WHERE store_id = ${storeId} AND id = ANY(${mediaIds as string[]}::uuid[])`.execute(tx);
        for (const row of r.rows) images.set(row.id, data.mediaSrc(storeId, { id: row.id, contentType: row.content_type }));
      }
      const products = new Map<string, ProductCard>();
      if (productIds.length > 0) {
        const r = await sql<{ id: string; handle: string; title_ar: string; title_en: string; price: string | null; currency: string | null; image: string | null }>`
          SELECT p.id, p.handle, p.title_ar, p.title_en,
                 (SELECT min(v.price_amount)::text FROM pub_catalog_variants v WHERE v.product_id = p.id) AS price,
                 (SELECT v.currency FROM pub_catalog_variants v WHERE v.product_id = p.id LIMIT 1) AS currency,
                 (SELECT i.src FROM pub_catalog_product_images i WHERE i.product_id = p.id ORDER BY i.position, i.id LIMIT 1) AS image
            FROM pub_catalog_products p WHERE p.id = ANY(${productIds as string[]}::uuid[])`.execute(tx);
        for (const row of r.rows) {
          products.set(row.id, {
            id: row.id,
            title: language === 'en' && row.title_en !== '' ? row.title_en : row.title_ar || row.title_en,
            path: `/products/${encodeURIComponent(row.handle)}`,
            image: row.image ?? undefined,
            price: row.price === null || row.currency === null ? '' : data.money(row.price, row.currency, language),
          });
        }
      }
      return { images, products };
    },

    async unsubscribe(token, at) {
      const found = await sql<{ customer_id: string; id: string }>`SELECT id, customer_id FROM campaign_recipients WHERE store_id = ${storeId} AND token = ${token}`.execute(tx);
      const row = found.rows[0];
      if (row === undefined) return false;
      await sql`UPDATE customers SET marketing_consent = 'no', marketing_consent_source = 'unsubscribe', marketing_consent_at = ${at}, updated_at = ${at} WHERE store_id = ${storeId} AND id = ${row.customer_id} AND erased_at IS NULL AND marketing_consent <> 'no'`.execute(tx);
      await sql`UPDATE campaign_recipients SET status = 'unsubscribed' WHERE store_id = ${storeId} AND id = ${row.id} AND status <> 'unsubscribed'`.execute(tx);
      await sql`UPDATE campaign_recipients SET status = 'unsubscribed', reason = 'no_consent' WHERE store_id = ${storeId} AND customer_id = ${row.customer_id} AND status = 'queued'`.execute(tx);
      return true;
    },
  };
}
