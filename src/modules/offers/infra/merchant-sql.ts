// The merchant's offers in SQL (spec 18.15). Every statement names the store, on top of row level security.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { MerchantOffersTx, Offer } from '../application/ports.ts';
import type { OfferStatus, TriggerKind, Version, VersionCode } from '../domain/offer.ts';

interface OfferRow {
  readonly id: string;
  readonly name: string;
  readonly trigger_kind: TriggerKind;
  readonly trigger_id: string | null;
  readonly starts_at: Date | null;
  readonly ends_at: Date | null;
  readonly status: OfferStatus;
  readonly split_percent: number;
  readonly versions: { code: VersionCode; product_id: string; variant_id: string | null; percent: number; headline_ar: string; headline_en: string }[];
}

/** The offers of the store that `which` keeps, each with its versions in order. */
export async function readOffers(tx: Tx, storeId: string, which: { readonly id?: string; readonly status?: OfferStatus }): Promise<Offer[]> {
  const r = await sql<OfferRow>`
    SELECT o.id, o.name, o.trigger_kind, o.trigger_id, o.starts_at, o.ends_at, o.status, o.split_percent,
           (SELECT jsonb_agg(jsonb_build_object('code', v.code, 'product_id', v.product_id, 'variant_id', v.variant_id, 'percent', v.percent, 'headline_ar', v.headline_ar, 'headline_en', v.headline_en) ORDER BY v.code)
              FROM offer_versions v WHERE v.store_id = o.store_id AND v.offer_id = o.id) AS versions
      FROM offers o
     WHERE o.store_id = ${storeId}
       AND (${which.id ?? null}::uuid IS NULL OR o.id = ${which.id ?? null}::uuid)
       AND (${which.status ?? null}::text IS NULL OR o.status = ${which.status ?? null}::text)
     ORDER BY o.created_at DESC, o.id`.execute(tx);
  return r.rows.map((row) => ({
    id: row.id,
    name: row.name,
    trigger: { kind: row.trigger_kind, id: row.trigger_id },
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    status: row.status,
    splitPercent: row.split_percent,
    versions: row.versions.map((v) => ({ code: v.code, productId: v.product_id, variantId: v.variant_id, percent: v.percent, headlineAr: v.headline_ar, headlineEn: v.headline_en })),
  }));
}

async function writeVersions(tx: Tx, storeId: string, offerId: string, versions: readonly Version[]): Promise<void> {
  await sql`DELETE FROM offer_versions WHERE store_id = ${storeId} AND offer_id = ${offerId}`.execute(tx);
  for (const v of versions) {
    await sql`
      INSERT INTO offer_versions (store_id, offer_id, code, product_id, variant_id, percent, headline_ar, headline_en)
      VALUES (${storeId}, ${offerId}, ${v.code}, ${v.productId}, ${v.variantId}, ${v.percent}, ${v.headlineAr}, ${v.headlineEn})`.execute(tx);
  }
}

export function merchantOffers(tx: Tx, storeId: string): MerchantOffersTx {
  return {
    list: () => readOffers(tx, storeId, {}),
    find: async (id) => (await readOffers(tx, storeId, { id }))[0],
    async insert(offer, at) {
      await sql`
        INSERT INTO offers (store_id, id, name, trigger_kind, trigger_id, starts_at, ends_at, status, split_percent, created_at, updated_at)
        VALUES (${storeId}, ${offer.id}, ${offer.name}, ${offer.trigger.kind}, ${offer.trigger.id}, ${offer.startsAt}, ${offer.endsAt}, ${offer.status}, ${offer.splitPercent}, ${at}, ${at})`.execute(tx);
      await writeVersions(tx, storeId, offer.id, offer.versions);
    },
    async replace(offer, at) {
      await sql`
        UPDATE offers SET name = ${offer.name}, trigger_kind = ${offer.trigger.kind}, trigger_id = ${offer.trigger.id}, starts_at = ${offer.startsAt}, ends_at = ${offer.endsAt},
               split_percent = ${offer.splitPercent}, updated_at = ${at}
         WHERE store_id = ${storeId} AND id = ${offer.id}`.execute(tx);
      await writeVersions(tx, storeId, offer.id, offer.versions);
    },
    async setStatus(id, status, at) {
      const r = await sql`
        UPDATE offers o SET status = ${status}, updated_at = ${at}
         WHERE o.store_id = ${storeId} AND o.id = ${id}
           AND (${status}::text <> 'active' OR NOT EXISTS (
             SELECT 1 FROM offers other WHERE other.store_id = o.store_id AND other.id <> o.id AND other.status = 'active'
                AND other.trigger_kind = o.trigger_kind AND other.trigger_id IS NOT DISTINCT FROM o.trigger_id))
        RETURNING o.id`.execute(tx);
      return r.rows.length > 0;
    },
    async remove(id) {
      await sql`DELETE FROM offers WHERE store_id = ${storeId} AND id = ${id}`.execute(tx);
    },
    async stats(id) {
      // An accepted offer's money counts while the order that carries it lives, and for a linked order only once paid.
      const r = await sql<{ code: VersionCode; shown: string; accepted: string; revenue: string }>`
        SELECT v.version AS code, count(*)::text AS shown, count(v.accepted_at)::text AS accepted,
               coalesce(sum(v.amount_minor) FILTER (WHERE o.status NOT IN ('rejected', 'expired', 'cancelled') AND (v.accepted_kind = 'same_order' OR o.payment_status = 'collected')), 0)::text AS revenue
          FROM offer_views v LEFT JOIN orders o ON o.store_id = v.store_id AND o.id = v.accepted_order_id
         WHERE v.store_id = ${storeId} AND v.offer_id = ${id}
         GROUP BY v.version ORDER BY v.version`.execute(tx);
      return r.rows.map((row) => ({ code: row.code, shown: Number(row.shown), accepted: Number(row.accepted), revenueMinor: row.revenue }));
    },
    async triggerExists(trigger) {
      if (trigger.kind === 'any') return true;
      const table = trigger.kind === 'product' ? sql.table('catalog_products') : sql.table('catalog_collections');
      const r = await sql`SELECT 1 FROM ${table} WHERE store_id = ${storeId} AND id = ${trigger.id}`.execute(tx);
      return r.rows.length > 0;
    },
    async versionExists(version) {
      const r = await sql`
        SELECT 1 FROM catalog_variants WHERE store_id = ${storeId} AND product_id = ${version.productId}
           AND (${version.variantId}::uuid IS NULL OR id = ${version.variantId}::uuid) LIMIT 1`.execute(tx);
      return r.rows.length > 0;
    },
  };
}
