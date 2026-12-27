// The webhook endpoints of one store and their delivery log (spec 18.12, migration 0181), for the owner's use cases.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { DeliveryRow, DeliveryStatus, EndpointRepository, EndpointRow } from '../application/ports.ts';

interface Row {
  id: string;
  url: string;
  topics: string[];
  enabled: boolean;
  disabled_reason: string | null;
  consecutive_failures: number;
  previous_secret_expires_at: Date | null;
  created_at: Date;
}

const FIELDS = sql`id, url, topics, enabled, disabled_reason, consecutive_failures, previous_secret_expires_at, created_at`;

const toEndpoint = (r: Row): EndpointRow => ({
  id: r.id,
  url: r.url,
  topics: r.topics,
  enabled: r.enabled,
  disabledReason: r.disabled_reason ?? undefined,
  consecutiveFailures: r.consecutive_failures,
  previousSecretExpiresAt: r.previous_secret_expires_at ?? undefined,
  createdAt: r.created_at,
});

interface LogRow {
  id: string;
  event_id: string;
  topic: string;
  resource_id: string | null;
  status: DeliveryStatus;
  attempts: number;
  response_status: number | null;
  error_code: string | null;
  duration_ms: number | null;
  occurred_at: Date;
  last_attempt_at: Date | null;
  next_attempt_at: Date;
}

const toDelivery = (r: LogRow): DeliveryRow => ({
  id: r.id,
  eventId: r.event_id,
  topic: r.topic,
  resourceId: r.resource_id ?? undefined,
  status: r.status,
  attempts: r.attempts,
  responseStatus: r.response_status ?? undefined,
  errorCode: r.error_code ?? undefined,
  durationMs: r.duration_ms ?? undefined,
  occurredAt: r.occurred_at,
  lastAttemptAt: r.last_attempt_at ?? undefined,
  nextAttemptAt: r.next_attempt_at,
});

export function createPostgresEndpoints(db: Pick<Database, 'withStore'>): EndpointRepository {
  return {
    list: (storeId) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<Row>`SELECT ${FIELDS} FROM webhook_endpoints WHERE store_id = ${storeId}::uuid ORDER BY created_at, id`.execute(tx);
        return r.rows.map(toEndpoint);
      }),
    find: (storeId, endpointId) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<Row>`SELECT ${FIELDS} FROM webhook_endpoints WHERE store_id = ${storeId}::uuid AND id = ${endpointId}::uuid`.execute(tx);
        const row = r.rows[0];
        return row === undefined ? undefined : toEndpoint(row);
      }),
    insert: (storeId, row) =>
      db.withStore(storeId, async (tx) => {
        await sql`
          INSERT INTO webhook_endpoints (store_id, id, url, topics, created_by, created_at, updated_at)
          VALUES (${storeId}::uuid, ${row.id}::uuid, ${row.url}, ${[...row.topics]}::text[], ${row.createdBy}::uuid, ${row.at}, ${row.at})`.execute(tx);
      }),
    update: (storeId, endpointId, patch, at) =>
      db.withStore(storeId, async (tx) => {
        const enabled = patch.enabled ?? null;
        const r = await sql`
          UPDATE webhook_endpoints SET
            url = COALESCE(${patch.url ?? null}, url),
            topics = COALESCE(${patch.topics === undefined ? null : [...patch.topics]}::text[], topics),
            enabled = COALESCE(${enabled}::boolean, enabled),
            disabled_reason = CASE WHEN ${enabled}::boolean IS TRUE THEN NULL WHEN ${enabled}::boolean IS FALSE AND enabled THEN 'owner' ELSE disabled_reason END,
            consecutive_failures = CASE WHEN ${enabled}::boolean IS TRUE THEN 0 ELSE consecutive_failures END,
            updated_at = ${at}
          WHERE store_id = ${storeId}::uuid AND id = ${endpointId}::uuid RETURNING id`.execute(tx);
        if (enabled === false) await sql`UPDATE webhook_deliveries SET status = 'cancelled' WHERE store_id = ${storeId}::uuid AND endpoint_id = ${endpointId}::uuid AND status = 'pending'`.execute(tx);
        return r.rows.length > 0;
      }),
    setPreviousSecretExpiry: (storeId, endpointId, expiresAt, at) =>
      db.withStore(storeId, async (tx) => {
        await sql`UPDATE webhook_endpoints SET previous_secret_expires_at = ${expiresAt}, updated_at = ${at} WHERE store_id = ${storeId}::uuid AND id = ${endpointId}::uuid`.execute(tx);
      }),
    remove: (storeId, endpointId) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql`DELETE FROM webhook_endpoints WHERE store_id = ${storeId}::uuid AND id = ${endpointId}::uuid RETURNING id`.execute(tx);
        return r.rows.length > 0;
      }),
    deliveries: (storeId, endpointId, limit) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<LogRow>`
          SELECT id, event_id, topic, resource_id, status, attempts, response_status, error_code, duration_ms, occurred_at, last_attempt_at, next_attempt_at
            FROM webhook_deliveries WHERE store_id = ${storeId}::uuid AND endpoint_id = ${endpointId}::uuid ORDER BY created_at DESC, id DESC LIMIT ${limit}`.execute(tx);
        return r.rows.map(toDelivery);
      }),
    addTest: (storeId, endpointId, delivery) =>
      db.withStore(storeId, async (tx) => {
        await sql`
          INSERT INTO webhook_deliveries (store_id, id, endpoint_id, event_id, topic, next_attempt_at, occurred_at, created_at)
          VALUES (${storeId}::uuid, ${delivery.id}::uuid, ${endpointId}::uuid, ${delivery.eventId}::uuid, ${delivery.topic}, ${delivery.at}, ${delivery.at}, ${delivery.at})`.execute(tx);
      }),
    requeue: (storeId, endpointId, deliveryId, at) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql`
          UPDATE webhook_deliveries SET status = 'pending', attempts = 0, next_attempt_at = ${at}
           WHERE store_id = ${storeId}::uuid AND endpoint_id = ${endpointId}::uuid AND id = ${deliveryId}::uuid RETURNING id`.execute(tx);
        return r.rows.length > 0;
      }),
  };
}
