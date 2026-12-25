// The statements of the holds (migration 0067), on the transaction the payments use case opened.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { newId } from '../../../kernel/ids.ts';
import { parseSnapshot, isPaymentMethod, type PaymentMethod } from '../../orders/index.ts';
import { HOLD_STATUSES, type Hold, type HoldStatus } from '../domain/holds.ts';
import type { HoldStore } from '../application/ports.ts';

interface HoldRow {
  readonly store_id: string;
  readonly id: string;
  readonly method: string;
  readonly amount_minor: string;
  readonly currency: string;
  readonly snapshot: unknown;
  readonly status: string;
  readonly provider_ref: string | null;
  readonly redirect_url: string | null;
  readonly start_key: string;
  readonly request_hash: string;
  readonly expires_at: Date;
  readonly created_at: Date;
  readonly settled_at: Date | null;
  readonly reason: string;
}

const COLUMNS = sql.raw(
  'store_id, id, method, amount_minor::text AS amount_minor, currency, snapshot, status, provider_ref, redirect_url, start_key, request_hash, expires_at, created_at, settled_at, reason',
);

function statusOf(value: string): HoldStatus {
  const found = HOLD_STATUSES.find((s) => s === value);
  if (found === undefined) throw new RangeError('a hold with a status nobody knows');
  return found;
}

function methodOf(value: string): PaymentMethod {
  if (!isPaymentMethod(value)) throw new RangeError('a hold with a method nobody knows');
  return value;
}

function holdOf(row: HoldRow): Hold {
  return {
    storeId: row.store_id,
    orderId: row.id,
    method: methodOf(row.method),
    amountMinor: BigInt(row.amount_minor),
    currency: row.currency,
    snapshot: parseSnapshot(row.snapshot),
    status: statusOf(row.status),
    providerRef: row.provider_ref,
    redirectUrl: row.redirect_url,
    startKey: row.start_key,
    requestHash: row.request_hash,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    settledAt: row.settled_at,
    reason: row.reason,
  };
}

export function holdMethods(tx: Tx, storeId: string): HoldStore {
  return {
    async lockStartKey(startKey) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${storeId}:hold:${startKey}`}, 0))`.execute(tx);
    },

    async holdByStartKey(startKey) {
      const r = await sql<HoldRow>`
        SELECT ${COLUMNS} FROM payment_holds WHERE store_id = ${storeId} AND start_key = ${startKey} AND status IN ('awaiting', 'paid')`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : holdOf(row);
    },

    async insertHold(hold) {
      await sql`
        INSERT INTO payment_holds (store_id, id, method, amount_minor, currency, snapshot, status, start_key, request_hash, expires_at, created_at)
        VALUES (${storeId}, ${hold.orderId}::uuid, ${hold.method}, ${hold.amountMinor.toString()}::bigint, ${hold.currency}, ${JSON.stringify(hold.snapshot)}::jsonb, 'awaiting',
                ${hold.startKey}, ${hold.requestHash}, ${hold.expiresAt}::timestamptz, ${hold.createdAt}::timestamptz)`.execute(tx);
    },

    async lockHold(orderId) {
      const r = await sql<HoldRow>`SELECT ${COLUMNS} FROM payment_holds WHERE store_id = ${storeId} AND id = ${orderId}::uuid FOR UPDATE`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : holdOf(row);
    },

    async saveProviderRef(orderId, providerRef, redirectUrl) {
      await sql`UPDATE payment_holds SET provider_ref = ${providerRef}, redirect_url = ${redirectUrl} WHERE store_id = ${storeId} AND id = ${orderId}::uuid`.execute(tx);
    },

    async settleHold(orderId, status, reason, at) {
      await sql`
        UPDATE payment_holds SET status = ${status}, reason = ${reason}, settled_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND id = ${orderId}::uuid`.execute(tx);
    },

    async awaitingFor(who) {
      const r = await sql<{ by_phone: number; by_ip: number }>`
        SELECT count(*) FILTER (WHERE snapshot -> 'customer' ->> 'phone' = ${who.phone})::integer AS by_phone,
               count(*) FILTER (WHERE snapshot ->> 'ip' = ${who.ip})::integer AS by_ip
          FROM payment_holds WHERE store_id = ${storeId} AND status = 'awaiting'`.execute(tx);
      return { byPhone: r.rows[0]?.by_phone ?? 0, byIp: r.rows[0]?.by_ip ?? 0 };
    },

    async audit(line, at) {
      await sql`
        INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, entity_id, details, created_at)
        VALUES (${storeId}, ${newId()}::uuid, NULL, 'worker', ${line.action}, 'payment_hold', ${line.entityId}::uuid, ${JSON.stringify(line.details)}::jsonb, ${at}::timestamptz)`.execute(tx);
    },
  };
}
