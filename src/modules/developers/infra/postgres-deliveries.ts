// The delivery queue (spec 18.12). Which endpoints have something due is read across stores as the platform role (ids and
// times only); everything else runs inside the endpoint's store. One sender at a time holds an endpoint (busy_until).
import { sql } from 'kysely';
import type { Clock } from '../../../kernel/clock.ts';
import type { Database } from '../../../kernel/db/index.ts';
import { appendEvent } from '../../../kernel/events/index.ts';
import type { ClaimedDelivery, DeliveryRepository } from '../application/ports.ts';

/** The sweep has no store: it runs in the platform's own scope (as the job leases do). */
const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';

export function createPostgresDeliveries(db: Pick<Database, 'withStore' | 'withPlatform'>, clock: Clock): DeliveryRepository {
  return {
    async fanOut({ tx, event }, { topic, resourceId }) {
      await sql`
        INSERT INTO webhook_deliveries (store_id, id, endpoint_id, event_id, topic, resource_id, next_attempt_at, occurred_at, created_at)
        SELECT e.store_id, gen_random_uuid(), e.id, ${event.id}::uuid, ${topic}, ${resourceId}::uuid, ${clock.now()},
               o.created_at, ${clock.now()}
          FROM webhook_endpoints e JOIN outbox_events o ON o.store_id = e.store_id AND o.id = ${event.id}::uuid
         WHERE e.store_id = ${event.storeId}::uuid AND e.enabled AND ${topic} = ANY (e.topics)
        ON CONFLICT (store_id, endpoint_id, event_id) DO NOTHING`.execute(tx);
    },

    dueEndpoints: (now, limit) =>
      db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string; id: string }>`
          SELECT e.store_id, e.id FROM webhook_endpoints e
           CROSS JOIN LATERAL (
             SELECT min(d.next_attempt_at) AS first FROM webhook_deliveries d
              WHERE d.store_id = e.store_id AND d.endpoint_id = e.id AND d.status = 'pending' AND d.next_attempt_at <= ${now}) due
           WHERE e.enabled AND (e.busy_until IS NULL OR e.busy_until < ${now}) AND due.first IS NOT NULL
           ORDER BY due.first, e.id LIMIT ${limit}`.execute(tx);
        return r.rows.map((row) => ({ storeId: row.store_id, endpointId: row.id }));
      }),

    claim: (storeId, endpointId, now, until) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<{ url: string; previous_secret_expires_at: Date | null }>`
          UPDATE webhook_endpoints SET busy_until = ${until}
           WHERE store_id = ${storeId}::uuid AND id = ${endpointId}::uuid AND enabled AND (busy_until IS NULL OR busy_until < ${now})
          RETURNING url, previous_secret_expires_at`.execute(tx);
        const row = r.rows[0];
        return row === undefined ? undefined : { url: row.url, previousSecretExpiresAt: row.previous_secret_expires_at ?? undefined };
      }),

    nextDue: (storeId, endpointId, now) =>
      db.withStore(storeId, async (tx): Promise<ClaimedDelivery | undefined> => {
        const r = await sql<{ id: string; event_id: string; topic: string; resource_id: string | null; attempts: number; occurred_at: Date }>`
          SELECT id, event_id, topic, resource_id, attempts, occurred_at FROM webhook_deliveries
           WHERE store_id = ${storeId}::uuid AND endpoint_id = ${endpointId}::uuid AND status = 'pending' AND next_attempt_at <= ${now}
           ORDER BY next_attempt_at, created_at, id LIMIT 1`.execute(tx);
        const row = r.rows[0];
        return row === undefined
          ? undefined
          : { id: row.id, eventId: row.event_id, topic: row.topic, resourceId: row.resource_id ?? undefined, attempts: row.attempts, occurredAt: row.occurred_at };
      }),

    renew: (storeId, endpointId, until) =>
      db.withStore(storeId, async (tx) => {
        await sql`UPDATE webhook_endpoints SET busy_until = ${until} WHERE store_id = ${storeId}::uuid AND id = ${endpointId}::uuid`.execute(tx);
      }),

    release: (storeId, endpointId) =>
      db.withStore(storeId, async (tx) => {
        await sql`UPDATE webhook_endpoints SET busy_until = NULL WHERE store_id = ${storeId}::uuid AND id = ${endpointId}::uuid`.execute(tx);
      }),

    record: (storeId, endpointId, deliveryId, outcome, now, switchOffAfter) =>
      db.withStore(storeId, async (tx) => {
        const status = outcome.ok ? 'succeeded' : outcome.retryAt === undefined ? 'failed' : 'pending';
        await sql`
          UPDATE webhook_deliveries SET status = ${status}, attempts = attempts + 1, next_attempt_at = ${outcome.retryAt ?? now},
                 response_status = ${outcome.responseStatus ?? null}, error_code = ${outcome.errorCode ?? null},
                 duration_ms = ${outcome.durationMs}, last_attempt_at = ${now}
           WHERE store_id = ${storeId}::uuid AND id = ${deliveryId}::uuid AND status = 'pending'`.execute(tx);
        const r = await sql<{ consecutive_failures: number; enabled: boolean }>`
          UPDATE webhook_endpoints SET consecutive_failures = CASE WHEN ${outcome.ok} THEN 0 ELSE consecutive_failures + 1 END
           WHERE store_id = ${storeId}::uuid AND id = ${endpointId}::uuid RETURNING consecutive_failures, enabled`.execute(tx);
        const endpoint = r.rows[0];
        if (outcome.ok || endpoint === undefined || !endpoint.enabled || endpoint.consecutive_failures < switchOffAfter) return { switchedOff: false };
        const off = await sql<{ disabled_count: number }>`
          UPDATE webhook_endpoints SET enabled = false, disabled_reason = 'failures', disabled_count = disabled_count + 1, updated_at = ${now}
           WHERE store_id = ${storeId}::uuid AND id = ${endpointId}::uuid RETURNING disabled_count`.execute(tx);
        await sql`UPDATE webhook_deliveries SET status = 'cancelled' WHERE store_id = ${storeId}::uuid AND endpoint_id = ${endpointId}::uuid AND status = 'pending'`.execute(tx);
        await appendEvent(
          tx,
          { type: 'webhook.endpoint_disabled', entityType: 'webhook_endpoint', entityId: endpointId, entityVersion: off.rows[0]?.disabled_count ?? 1, payload: { failures: endpoint.consecutive_failures } },
          clock,
        );
        return { switchedOff: true };
      }),

    sweep: (olderThan) =>
      db.withStore(PLATFORM_SCOPE, async (tx) => {
        const r = await sql<{ removed: number }>`SELECT webhook_sweep(${olderThan}) AS removed`.execute(tx);
        return r.rows[0]?.removed ?? 0;
      }),
  };
}
