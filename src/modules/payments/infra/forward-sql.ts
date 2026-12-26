// The statements of the refunds on their way to a gateway (migration 0092), on the transaction the payments use case opened.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { ForwardStore } from '../application/ports.ts';

export function forwardMethods(tx: Tx, storeId: string): ForwardStore {
  return {
    async claimForward(ledgerId, at) {
      // Taking a row moves its next try on by a growing wait, so a worker that dies with it hands it back after the wait. The wait is
      // never shorter than 90 seconds, longer than the longest call an app may make (MAX_APP_CALL_MS, a minute): a slow refund still
      // on its way is never taken by a second worker and sent twice (no gateway gives a refund key that would stop it). An earlier
      // refund of the same order that is still waiting goes first: the gateway is told them in the order they were made.
      const taken = await sql<{ order_id: string; attempts: number }>`
        UPDATE payment_refund_forwards f SET attempts = attempts + 1, next_attempt_at = ${at}::timestamptz + GREATEST(interval '90 seconds', LEAST(interval '1 hour', interval '30 seconds' * power(2, attempts)))
         WHERE f.store_id = ${storeId} AND f.ledger_id = ${ledgerId}::uuid AND f.status = 'pending' AND f.next_attempt_at <= ${at}::timestamptz
           AND NOT EXISTS (SELECT 1 FROM payment_refund_forwards e
                            WHERE e.store_id = f.store_id AND e.order_id = f.order_id AND e.status = 'pending' AND (e.created_at, e.ledger_id) < (f.created_at, f.ledger_id))
        RETURNING f.order_id, f.attempts`.execute(tx);
      const claimed = taken.rows[0];
      if (claimed === undefined) return undefined;
      const row = (
        await sql<{ amount_minor: string; currency: string; idempotency_key: string; provider_ref: string | null; before_minor: string }>`
          SELECT t.amount_minor::text AS amount_minor, t.currency, t.idempotency_key,
                 (SELECT c.provider_ref FROM payment_transactions c WHERE c.store_id = t.store_id AND c.order_id = t.order_id AND c.kind = 'capture' AND c.provider = 'card' AND c.provider_ref IS NOT NULL ORDER BY c.at, c.id LIMIT 1) AS provider_ref,
                 (SELECT COALESCE(sum(r.amount_minor), 0)::text FROM payment_refund_forwards d JOIN payment_transactions r ON r.store_id = d.store_id AND r.id = d.ledger_id
                   WHERE d.store_id = t.store_id AND d.order_id = t.order_id AND d.status = 'done') AS before_minor
            FROM payment_transactions t WHERE t.store_id = ${storeId} AND t.id = ${ledgerId}::uuid`.execute(tx)
      ).rows[0];
      if (row === undefined) return undefined;
      return {
        ledgerId,
        orderId: claimed.order_id,
        amountMinor: BigInt(row.amount_minor),
        currency: row.currency,
        providerRef: row.provider_ref,
        idempotencyKey: row.idempotency_key,
        refundedBeforeMinor: BigInt(row.before_minor),
        attempts: claimed.attempts,
      };
    },

    async finishForward(ledgerId, outcome, result, at) {
      await sql`
        UPDATE payment_refund_forwards SET status = ${outcome}, provider_ref = ${result.providerRef}, reason = ${result.reason.slice(0, 200)}, settled_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND ledger_id = ${ledgerId}::uuid AND status = 'pending'`.execute(tx);
    },

    async hasOpenWork(method) {
      const r = await sql<{ open: boolean }>`
        SELECT (EXISTS (SELECT 1 FROM payment_holds WHERE store_id = ${storeId} AND method = ${method} AND status = 'awaiting')
             OR EXISTS (SELECT 1 FROM payment_refund_forwards WHERE store_id = ${storeId} AND status = 'pending')) AS open`.execute(tx);
      return r.rows[0]?.open === true;
    },
  };
}
