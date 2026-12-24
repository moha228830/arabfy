// NotificationsRepository on Postgres (migration 0024). Every statement runs in the transaction of one
// store (withStore, row level security on), except the two reads of the worker, which cross stores as
// the platform role and see only the columns migration 0024 grants it.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import { currentTraceId } from '../../../kernel/request-scope.ts';
import type { DueMail, NotificationsRepository, PanelRow } from '../application/ports.ts';
import type { Locale, MailKind, MailParams, PanelKind, PanelParams } from '../domain/types.ts';

interface DueRow {
  id: string;
  idempotency_key: string;
  kind: MailKind;
  entity_type: string;
  entity_id: string;
  locale: Locale;
  to_address: string;
  params: MailParams;
  attempts: number;
  trace_id: string | null;
  created_at: Date;
}

interface PanelDbRow {
  id: string;
  kind: PanelKind;
  params: PanelParams;
  created_at: Date;
  read_at: Date | null;
}

export function createPostgresNotifications(db: Pick<Database, 'withPlatform'>): NotificationsRepository {
  return {
    async addMail(tx: Tx, m) {
      const r = await sql`
        INSERT INTO notification_mails
          (store_id, id, idempotency_key, kind, recipient, entity_type, entity_id, locale, to_address, params, created_at, next_attempt_at, trace_id)
        VALUES
          (NULLIF(current_setting('app.store_id', true), '')::uuid, ${m.id}, ${m.idempotencyKey}, ${m.kind}, ${m.recipient}, ${m.entityType},
           ${m.entityId}, ${m.locale}, ${m.to}, ${JSON.stringify(m.params)}::jsonb, ${m.at}, ${m.at}, ${currentTraceId() ?? null})
        ON CONFLICT (store_id, idempotency_key) DO NOTHING`.execute(tx);
      return (r.numAffectedRows ?? 0n) > 0n;
    },

    async addPanel(tx: Tx, n) {
      const r = await sql`
        INSERT INTO panel_notifications (store_id, id, idempotency_key, kind, entity_type, entity_id, params, created_at)
        VALUES (NULLIF(current_setting('app.store_id', true), '')::uuid, ${n.id}, ${n.idempotencyKey}, ${n.kind}, ${n.entityType}, ${n.entityId},
                ${JSON.stringify(n.params)}::jsonb, ${n.at})
        ON CONFLICT (store_id, idempotency_key) DO NOTHING`.execute(tx);
      return (r.numAffectedRows ?? 0n) > 0n;
    },

    async storesWithMailDue(now) {
      return db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string }>`
          SELECT DISTINCT store_id FROM notification_mails WHERE status = 'pending' AND next_attempt_at <= ${now} ORDER BY store_id`.execute(tx);
        return r.rows.map((row) => row.store_id);
      });
    },

    async claimDue(tx: Tx, now, limit, holdUntil): Promise<DueMail[]> {
      const r = await sql<DueRow>`
        UPDATE notification_mails SET next_attempt_at = ${holdUntil}
         WHERE id IN (
           SELECT id FROM notification_mails
            WHERE status = 'pending' AND next_attempt_at <= ${now}
            ORDER BY next_attempt_at, id
            LIMIT ${limit}
            FOR UPDATE SKIP LOCKED)
        RETURNING id, idempotency_key, kind, entity_type, entity_id, locale, to_address, params, attempts, trace_id, created_at`.execute(tx);
      // An UPDATE returns its rows in no order: the oldest goes first.
      return r.rows.toSorted((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.id.localeCompare(b.id)).map((row) => ({
        id: row.id,
        idempotencyKey: row.idempotency_key,
        kind: row.kind,
        entityType: row.entity_type,
        entityId: row.entity_id,
        locale: row.locale,
        to: row.to_address,
        params: row.params,
        attempts: row.attempts,
        traceId: row.trace_id ?? undefined,
      }));
    },

    async markSent(tx: Tx, id, at) {
      await sql`UPDATE notification_mails SET status = 'sent', sent_at = ${at}, last_error = NULL WHERE id = ${id}`.execute(tx);
    },

    async markSkipped(tx: Tx, id) {
      await sql`UPDATE notification_mails SET status = 'skipped' WHERE id = ${id}`.execute(tx);
    },

    async markFailed(tx: Tx, id, failure) {
      await sql`
        UPDATE notification_mails
           SET attempts = ${failure.attempts}, next_attempt_at = ${failure.next}, last_error = ${failure.code},
               status = ${failure.dead ? 'dead' : 'pending'}
         WHERE id = ${id}`.execute(tx);
    },

    async activeStores() {
      return db.withPlatform(async (tx) => {
        const r = await sql<{ id: string }>`SELECT id FROM stores WHERE status NOT IN ('deleted', 'closed') ORDER BY id`.execute(tx);
        return r.rows.map((row) => row.id);
      });
    },

    async listPanel(tx: Tx, q): Promise<PanelRow[]> {
      const r = await sql<PanelDbRow>`
        SELECT id, kind, params, created_at, read_at
          FROM panel_notifications
         WHERE kind = ANY(${[...q.kinds]}::text[])
           ${q.unreadOnly ? sql`AND read_at IS NULL` : sql``}
           ${q.before === undefined ? sql`` : sql`AND (created_at, id) < (${q.before.at}::timestamptz, ${q.before.id}::uuid)`}
         ORDER BY created_at DESC, id DESC
         LIMIT ${q.limit}`.execute(tx);
      return r.rows.map((row) => ({ id: row.id, kind: row.kind, params: row.params, createdAt: row.created_at, readAt: row.read_at }));
    },

    async unreadCount(tx: Tx, kinds) {
      const r = await sql<{ n: string }>`SELECT count(*) AS n FROM panel_notifications WHERE read_at IS NULL AND kind = ANY(${[...kinds]}::text[])`.execute(tx);
      return Number(r.rows[0]?.n ?? 0);
    },

    async markRead(tx: Tx, input) {
      const r = await sql`
        UPDATE panel_notifications SET read_at = ${input.at}
         WHERE read_at IS NULL AND kind = ANY(${[...input.kinds]}::text[])
           ${input.ids === undefined ? sql`` : sql`AND id = ANY(${[...input.ids]}::uuid[])`}`.execute(tx);
      return Number(r.numAffectedRows ?? 0n);
    },
  };
}
