// The confirmations on Postgres (migration 0222). The order is read from its table, on the transaction of one store.
import type { OrderStatus } from '../../orders/index.ts';
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { ConfirmationItem, ConfirmationRow, ConfirmationsRepository, ConfirmationsTx } from '../application/ports.ts';
import { DEFAULT_SETTINGS, type ConfirmationOutcome, type ConfirmationSettings, type ConfirmationState } from '../domain/confirmation.ts';

interface Row {
  readonly order_id: string;
  readonly state: ConfirmationState;
  readonly requests: number;
  readonly created_at: Date;
  readonly requested_at: Date | null;
  readonly delivered_at: Date | null;
  readonly confirmed_at: Date | null;
  readonly declined_at: Date | null;
  readonly no_reply_at: Date | null;
  readonly outcome: ConfirmationOutcome | null;
}

const rowOf = (r: Row): ConfirmationRow => ({
  orderId: r.order_id,
  state: r.state,
  requests: r.requests,
  createdAt: r.created_at,
  requestedAt: r.requested_at,
  deliveredAt: r.delivered_at,
  confirmedAt: r.confirmed_at,
  declinedAt: r.declined_at,
  noReplyAt: r.no_reply_at,
  outcome: r.outcome,
});

const COLUMNS = sql.raw('c.order_id, c.state, c.requests, c.created_at, c.requested_at, c.delivered_at, c.confirmed_at, c.declined_at, c.no_reply_at, c.outcome');

export function createPostgresConfirmations(db: Database): ConfirmationsRepository<Tx> {
  return {
    inStore: (storeId, fn) => db.withStore(storeId, (tx) => fn(storeTx(tx))),

    async storesWithWork(now) {
      const rows = await db.withPlatform(async (tx) =>
        (await sql<{ store_id: string }>`SELECT DISTINCT store_id FROM order_confirmations WHERE (state = 'queued' AND next_attempt_at <= ${now}::timestamptz) OR state IN ('requested', 'delivered')`.execute(tx)).rows);
      return rows.map((r) => r.store_id);
    },

    async queued(storeId, now, limit) {
      const r = await db.withStore(storeId, async (tx) => (await sql<{ order_id: string }>`SELECT order_id FROM order_confirmations WHERE state = 'queued' AND next_attempt_at <= ${now}::timestamptz ORDER BY next_attempt_at LIMIT ${limit}`.execute(tx)).rows);
      return r.map((x) => x.order_id);
    },
  };
}

const STORE = sql`NULLIF(current_setting('app.store_id', true), '')::uuid`;

function storeTx(tx: Tx): ConfirmationsTx<Tx> {
  const one = async (orderId: string, lock: boolean): Promise<ConfirmationRow | undefined> => {
    const r = await sql<Row>`SELECT ${COLUMNS} FROM order_confirmations c WHERE c.order_id = ${orderId}::uuid ${lock ? sql`FOR UPDATE` : sql``}`.execute(tx);
    return r.rows[0] === undefined ? undefined : rowOf(r.rows[0]);
  };
  return {
    scope: tx,
    async settings(): Promise<ConfirmationSettings> {
      const r = await sql<{ mode: ConfirmationSettings['mode']; risk_threshold: number; auto_confirm: boolean; auto_cancel: boolean; no_reply_hours: number }>`
        SELECT mode, risk_threshold, auto_confirm, auto_cancel, no_reply_hours FROM confirmation_settings`.execute(tx);
      const s = r.rows[0];
      return s === undefined ? DEFAULT_SETTINGS : { mode: s.mode, riskThreshold: s.risk_threshold, autoConfirm: s.auto_confirm, autoCancel: s.auto_cancel, noReplyHours: s.no_reply_hours };
    },
    async saveSettings(s, at) {
      await sql`
        INSERT INTO confirmation_settings (store_id, mode, risk_threshold, auto_confirm, auto_cancel, no_reply_hours, updated_at)
        VALUES (${STORE}, ${s.mode}, ${s.riskThreshold}, ${s.autoConfirm}, ${s.autoCancel}, ${s.noReplyHours}, ${at}::timestamptz)
        ON CONFLICT (store_id) DO UPDATE SET mode = EXCLUDED.mode, risk_threshold = EXCLUDED.risk_threshold, auto_confirm = EXCLUDED.auto_confirm, auto_cancel = EXCLUDED.auto_cancel, no_reply_hours = EXCLUDED.no_reply_hours, updated_at = EXCLUDED.updated_at`.execute(tx);
    },
    async channelOn() {
      return (await sql`SELECT 1 FROM app_installs WHERE store_id = ${STORE} AND kind = 'notifications' AND state = 'enabled' LIMIT 1`.execute(tx)).rows.length > 0;
    },
    async installId() {
      return (await sql<{ install_id: string }>`SELECT id AS install_id FROM app_installs WHERE store_id = ${STORE} AND kind = 'notifications' AND state = 'enabled' LIMIT 1`.execute(tx)).rows[0]?.install_id;
    },
    async order(orderId) {
      const r = await sql<{ status: OrderStatus; payment_method: string; language: 'ar' | 'en' }>`SELECT status, payment_method, language FROM orders WHERE store_id = ${STORE} AND id = ${orderId}::uuid`.execute(tx);
      const o = r.rows[0];
      return o === undefined ? undefined : { status: o.status, paymentMethod: o.payment_method, language: o.language };
    },
    async add(orderId, at) {
      await sql`INSERT INTO order_confirmations (store_id, order_id, state, next_attempt_at, created_at) VALUES (${STORE}, ${orderId}::uuid, 'queued', ${at}::timestamptz, ${at}::timestamptz) ON CONFLICT (store_id, order_id) DO NOTHING`.execute(tx);
    },
    lock: (orderId) => one(orderId, true),
    get: (orderId) => one(orderId, false),
    async list(query) {
      const r = await sql<Row & { number: string; status: OrderStatus; total_minor: string; currency: string }>`
        SELECT ${COLUMNS}, o.number::text AS number, o.status, o.total_minor::text AS total_minor, o.currency
          FROM order_confirmations c JOIN orders o ON o.store_id = c.store_id AND o.id = c.order_id
         WHERE true
           ${query.state === undefined ? sql`` : sql`AND c.state = ${query.state}`}
           ${query.orderIds === undefined ? sql`` : sql`AND c.order_id = ANY(${query.orderIds}::uuid[])`}
           ${query.before === undefined ? sql`` : sql`AND (c.created_at, c.order_id) < (${query.before.at}::timestamptz, ${query.before.orderId}::uuid)`}
         ORDER BY c.created_at DESC, c.order_id DESC LIMIT ${query.limit}`.execute(tx);
      return r.rows.map((row): ConfirmationItem => ({ ...rowOf(row), number: Number(row.number), orderStatus: row.status, totalMinor: row.total_minor, currency: row.currency }));
    },
    async remove(orderId) {
      await sql`DELETE FROM order_confirmations WHERE order_id = ${orderId}::uuid`.execute(tx);
    },
    async claim(orderId, at, holdUntil) {
      const r = await sql<{ attempts: number }>`
        UPDATE order_confirmations SET attempts = attempts + 1, next_attempt_at = ${holdUntil}::timestamptz
         WHERE order_id = ${orderId}::uuid AND state = 'queued' AND next_attempt_at <= ${at}::timestamptz RETURNING attempts`.execute(tx);
      return r.rows[0];
    },
    async handedOver(orderId, at) {
      await sql`UPDATE order_confirmations SET next_attempt_at = 'infinity', last_request_at = ${at}::timestamptz WHERE order_id = ${orderId}::uuid`.execute(tx);
    },
    async setState(orderId, change) {
      const at = change.at;
      await sql`
        UPDATE order_confirmations SET state = ${change.state},
          requests = COALESCE(${change.requests ?? null}::int, requests),
          requested_at = CASE WHEN ${change.state} = 'requested' THEN ${at}::timestamptz ELSE requested_at END,
          delivered_at = CASE WHEN ${change.state} = 'delivered' THEN ${at}::timestamptz ELSE delivered_at END,
          confirmed_at = CASE WHEN ${change.state} = 'confirmed' THEN ${at}::timestamptz ELSE confirmed_at END,
          declined_at = CASE WHEN ${change.state} = 'declined' THEN ${at}::timestamptz ELSE declined_at END,
          no_reply_at = CASE WHEN ${change.state} = 'no_reply' THEN ${at}::timestamptz ELSE no_reply_at END
         WHERE order_id = ${orderId}::uuid`.execute(tx);
    },
    async setOutcome(orderId, outcome) {
      await sql`UPDATE order_confirmations SET outcome = ${outcome} WHERE order_id = ${orderId}::uuid`.execute(tx);
    },
    async reopen(orderId, at, requests) {
      await sql`UPDATE order_confirmations SET state = 'queued', requests = ${requests}, next_attempt_at = ${at}::timestamptz WHERE order_id = ${orderId}::uuid`.execute(tx);
    },
    async expire(before, at) {
      const r = await sql`UPDATE order_confirmations SET state = 'no_reply', no_reply_at = ${at}::timestamptz WHERE state IN ('requested', 'delivered') AND requested_at <= ${before}::timestamptz`.execute(tx);
      return Number(r.numAffectedRows ?? 0);
    },
    async lastRequestAt(orderId) {
      const r = await sql<{ at: Date | null }>`SELECT last_request_at AS at FROM order_confirmations WHERE order_id = ${orderId}::uuid`.execute(tx);
      return r.rows[0]?.at ?? undefined;
    },
  };
}
