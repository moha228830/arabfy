// TrafficWriter and TrafficMaintenance on Postgres (spec 18.11). A page view is one statement: the upsert of the
// visitor's live session and the append of the hit that takes its values. Every write is inside the store's own
// transaction, so row level security holds each row to this store.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import { SESSION_IDLE_MINUTES } from '../domain/visitor.ts';
import type { TrafficMaintenance, TrafficWriter } from '../application/ports.ts';

/** The store id the jobs run under: they reach no store's rows by row level security, only through their own functions. */
const NO_STORE = '00000000-0000-0000-0000-000000000000';
const JOB_TIMEOUT_MS = 60_000;

/** The day of `at` on the hits table's ring of eight (the table's own check holds it to this). */
const slotOf = (at: Date) => sql`(((${at}::timestamptz AT TIME ZONE 'UTC')::date - DATE '2000-01-01') % 8)::smallint`;

export function createPostgresTrafficWriter(db: Pick<Database, 'withStore'>): TrafficWriter {
  return {
    salt: (storeId, day, make) =>
      db.withStore(storeId, async (tx) => {
        await sql`INSERT INTO traffic_salts (day, salt) VALUES (${day}::date, ${make()}) ON CONFLICT (day) DO NOTHING`.execute(tx);
        const r = await sql<{ salt: Buffer }>`SELECT salt FROM traffic_salts WHERE day = ${day}::date`.execute(tx);
        const salt = r.rows[0]?.salt;
        if (salt === undefined) throw new Error('traffic salt missing');
        return salt;
      }),

    view: (storeId, hit) =>
      db.withStore(storeId, async (tx) => {
        const idle = sql`${hit.at}::timestamptz - make_interval(mins => ${SESSION_IDLE_MINUTES}::integer)`;
        // A session that was idle for 30 minutes starts anew with this hit's source; an open one keeps its own.
        const stale = sql`traffic_live.last_at <= ${idle}`;
        await sql`
          WITH live AS (
            INSERT INTO traffic_live (store_id, visitor, session_id, started_at, last_at, source, utm_source, utm_medium, utm_campaign)
            VALUES (${storeId}, ${hit.visitor}, ${hit.newSessionId}, ${hit.at}::timestamptz, ${hit.at}::timestamptz, ${hit.source}, ${hit.utmSource}, ${hit.utmMedium}, ${hit.utmCampaign})
            ON CONFLICT (store_id, visitor) DO UPDATE SET
              session_id = CASE WHEN ${stale} THEN excluded.session_id ELSE traffic_live.session_id END,
              started_at = CASE WHEN ${stale} THEN excluded.started_at ELSE traffic_live.started_at END,
              source = CASE WHEN ${stale} THEN excluded.source ELSE traffic_live.source END,
              utm_source = CASE WHEN ${stale} THEN excluded.utm_source ELSE traffic_live.utm_source END,
              utm_medium = CASE WHEN ${stale} THEN excluded.utm_medium ELSE traffic_live.utm_medium END,
              utm_campaign = CASE WHEN ${stale} THEN excluded.utm_campaign ELSE traffic_live.utm_campaign END,
              last_at = greatest(traffic_live.last_at, excluded.last_at)
            RETURNING session_id, source, utm_source, utm_medium, utm_campaign, (xmax = 0) AS first_of_day
          )
          INSERT INTO traffic_hits (store_id, slot, at, session_id, kind, page, subject_id, product_id, source, utm_source, utm_medium, utm_campaign, device, first_of_day)
          SELECT ${storeId}, ${slotOf(hit.at)}, ${hit.at}::timestamptz, l.session_id, 'view', ${hit.page}, ${hit.subjectId ?? null}::uuid,
                 ${hit.page === 'product' ? (hit.subjectId ?? null) : null}::uuid,
                 l.source, l.utm_source, l.utm_medium, l.utm_campaign, ${hit.device}, l.first_of_day
            FROM live l`.execute(tx);
      }),

    commerce: (storeId, event) =>
      db.withStore(storeId, async (tx) => {
        await sql`
          WITH live AS (
            UPDATE traffic_live SET last_at = greatest(last_at, ${event.at}::timestamptz)
             WHERE store_id = ${storeId} AND visitor = ${event.visitor} AND last_at > ${event.at}::timestamptz - make_interval(mins => ${SESSION_IDLE_MINUTES}::integer)
            RETURNING session_id, source, utm_source, utm_medium, utm_campaign
          )
          INSERT INTO traffic_carts (store_id, cart_id, session_id, source, utm_source, utm_medium, utm_campaign, device, bound_at)
          SELECT ${storeId}, c.id, l.session_id, l.source, l.utm_source, l.utm_medium, l.utm_campaign, ${event.device}, ${event.at}::timestamptz
            FROM carts c, live l WHERE c.store_id = ${storeId} AND c.token_hash = ${event.cartTokenHash}
          ON CONFLICT (store_id, cart_id) DO NOTHING`.execute(tx);
        await sql`
          INSERT INTO traffic_hits (store_id, slot, at, session_id, kind, product_id, source, utm_source, utm_medium, utm_campaign, device, first_of_day)
          SELECT ${storeId}, ${slotOf(event.at)}, ${event.at}::timestamptz, t.session_id, ${event.kind},
                 (SELECT v.product_id FROM catalog_variants v WHERE v.store_id = ${storeId} AND v.id = ${event.variantId ?? null}::uuid),
                 t.source, t.utm_source, t.utm_medium, t.utm_campaign, t.device, false
            FROM carts c JOIN traffic_carts t ON t.store_id = c.store_id AND t.cart_id = c.id
           WHERE c.store_id = ${storeId} AND c.token_hash = ${event.cartTokenHash}`.execute(tx);
      }),
  };
}

export function createPostgresTrafficMaintenance(db: Pick<Database, 'withStore'>): TrafficMaintenance {
  const call = (name: 'traffic_maintain' | 'traffic_rollup', at: Date): Promise<number> =>
    db.withStore(NO_STORE, async (tx) => {
      // The roll-up of a busy hour is longer than a request may take.
      await sql`SELECT set_config('statement_timeout', ${String(JOB_TIMEOUT_MS)}, true)`.execute(tx);
      const r = await sql<{ n: number }>`SELECT ${sql.raw(name)}(${at}::timestamptz) AS n`.execute(tx);
      return r.rows[0]?.n ?? 0;
    });
  return {
    maintain: (at) => call('traffic_maintain', at),
    rollup: (at) => call('traffic_rollup', at),
  };
}
