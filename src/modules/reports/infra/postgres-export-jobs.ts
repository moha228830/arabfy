// ExportJobStore on Postgres (spec 18.10). A worker finds what waits across stores as the platform role (read only) and
// does everything else inside the store's own transaction.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { ExportJob, ExportJobStore, ExportStatus } from '../application/ports.ts';

interface JobRow {
  id: string;
  store_id: string;
  kind: string;
  lang: 'ar' | 'en';
  from_day: string | null;
  to_day: string | null;
  by_period: 'day' | 'week' | 'month';
  status: ExportStatus;
  filename: string;
  object_key: string;
  link_secret: string;
  created_at: Date;
  expires_at: Date | null;
}

const FIELDS = sql`id, store_id, kind, lang, from_day::text AS from_day, to_day::text AS to_day, by_period, status, filename, object_key, link_secret, created_at, expires_at`;

const toJob = (r: JobRow): ExportJob => ({
  id: r.id,
  storeId: r.store_id,
  kind: r.kind,
  lang: r.lang,
  from: r.from_day ?? undefined,
  to: r.to_day ?? undefined,
  by: r.by_period,
  status: r.status,
  filename: r.filename,
  objectKey: r.object_key,
  linkSecret: r.link_secret,
  createdAt: r.created_at,
  expiresAt: r.expires_at ?? undefined,
});

export function createPostgresExportJobs(db: Pick<Database, 'withStore' | 'withPlatform'>): ExportJobStore {
  const one = async (storeId: string, query: ReturnType<typeof sql<JobRow>>): Promise<ExportJob | undefined> =>
    db.withStore(storeId, async (tx) => {
      const r = await query.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toJob(row);
    });

  return {
    create: (job) =>
      db.withStore(job.storeId, async (tx) => {
        const r = await sql`
          INSERT INTO report_exports (store_id, id, kind, lang, from_day, to_day, by_period, link_secret, requested_by, created_at)
          VALUES (${job.storeId}, ${job.id}::uuid, ${job.kind}, ${job.lang}, ${job.from ?? null}::date, ${job.to ?? null}::date, ${job.by}, ${job.linkSecret}, ${job.requestedBy}, ${job.createdAt})
          ON CONFLICT (store_id) WHERE status IN ('queued', 'running') DO NOTHING RETURNING id`.execute(tx);
        return r.rows.length > 0;
      }),

    latest: (storeId, kind) => one(storeId, sql<JobRow>`SELECT ${FIELDS} FROM report_exports WHERE store_id = ${storeId} AND kind = ${kind} ORDER BY created_at DESC, id DESC LIMIT 1`),
    find: (storeId, id) => one(storeId, sql<JobRow>`SELECT ${FIELDS} FROM report_exports WHERE store_id = ${storeId} AND id = ${id}::uuid`),

    waiting: (staleBefore, limit) =>
      db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string; id: string }>`
          SELECT store_id, id FROM report_exports WHERE status = 'queued' OR (status = 'running' AND started_at < ${staleBefore}) ORDER BY created_at, id LIMIT ${limit}`.execute(tx);
        return r.rows.map((x) => ({ storeId: x.store_id, id: x.id }));
      }),

    claim: (storeId, id, now, staleBefore) =>
      one(storeId, sql<JobRow>`UPDATE report_exports SET status = 'running', started_at = ${now}
        WHERE store_id = ${storeId} AND id = ${id}::uuid AND (status = 'queued' OR (status = 'running' AND started_at < ${staleBefore})) RETURNING ${FIELDS}`),

    ready: (storeId, id, file) =>
      db.withStore(storeId, async (tx) => {
        await sql`UPDATE report_exports SET status = 'ready', filename = ${file.filename}, object_key = ${file.objectKey}, finished_at = ${file.at}, expires_at = ${file.expiresAt}
                   WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
      }),

    failed: (storeId, id, code, at) =>
      db.withStore(storeId, async (tx) => {
        await sql`UPDATE report_exports SET status = 'failed', error_code = ${code.slice(0, 100)}, finished_at = ${at} WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
      }),

    due: (now, limit) =>
      db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string; id: string }>`SELECT store_id, id FROM report_exports WHERE status = 'ready' AND expires_at <= ${now} ORDER BY expires_at LIMIT ${limit}`.execute(tx);
        return r.rows.map((x) => ({ storeId: x.store_id, id: x.id }));
      }),

    expire: (storeId, id) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<{ object_key: string }>`UPDATE report_exports SET status = 'expired' WHERE store_id = ${storeId} AND id = ${id}::uuid AND status = 'ready' RETURNING object_key`.execute(tx);
        const key = r.rows[0]?.object_key;
        if (key === undefined) return { orphan: undefined };
        const shared = await sql`SELECT 1 FROM report_exports WHERE store_id = ${storeId} AND object_key = ${key} AND status = 'ready' LIMIT 1`.execute(tx);
        return { orphan: shared.rows.length === 0 ? key : undefined };
      }),
  };
}
