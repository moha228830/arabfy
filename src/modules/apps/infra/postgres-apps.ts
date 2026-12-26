// AppsRepository on Postgres (migrations 0090 and 0091): the installs of one store and the notifications waiting for the
// worker, on a transaction of the store (the app role, row level security on). Keys are not here: they are in store_secrets.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import { newId } from '../../../kernel/ids.ts';
import { PLAN_CODES, type PlanCode } from '../../plans/index.ts';
import type { AppsRepository, AppsTx, InstallRecord } from '../application/ports.ts';
import { parseState } from '../domain/lifecycle.ts';
import { isAppKind, type AppKind } from '../domain/manifest.ts';

interface InstallRow {
  readonly id: string;
  readonly app_id: string;
  readonly kind: string;
  readonly method: string | null;
  readonly state: string;
  readonly settings: Record<string, string>;
  readonly secret_hints: Record<string, string>;
  readonly version: number;
  readonly installed_at: Date;
  readonly updated_at: Date;
}

const COLUMNS = sql.raw('id, app_id, kind, method, state, settings, secret_hints, version, installed_at, updated_at');

function recordOf(row: InstallRow): InstallRecord {
  if (!isAppKind(row.kind)) throw new RangeError('an install of a kind nobody knows');
  return {
    id: row.id,
    appId: row.app_id,
    kind: row.kind,
    method: row.method === 'card' ? 'card' : null,
    state: parseState(row.state),
    settings: row.settings,
    secretHints: row.secret_hints,
    version: row.version,
    installedAt: row.installed_at,
    updatedAt: row.updated_at,
  };
}

export function createPostgresApps(db: Database): AppsRepository {
  return {
    inStore: (storeId, fn) => db.withStore(storeId, (tx) => fn(appsTx(tx, storeId))),

    // The worker sees, across stores, two columns of the notifications that are due and nothing more (migration 0091).
    async dueInbound(now, limit) {
      const rows = await db.withPlatform(async (tx) => (await sql<{ store_id: string; id: string }>`SELECT store_id, id FROM app_inbound WHERE status = 'pending' AND next_attempt_at <= ${now}::timestamptz ORDER BY next_attempt_at, id LIMIT ${limit}`.execute(tx)).rows);
      return rows.map((r) => ({ storeId: r.store_id, id: r.id }));
    },
  };
}

type Tx = Parameters<Parameters<Database['withStore']>[1]>[0];

function appsTx(tx: Tx, storeId: string): AppsTx {
  return {
    async currency() {
      const r = await sql<{ currency: string }>`SELECT currency FROM store_profile WHERE store_id = ${storeId}`.execute(tx);
      return r.rows[0]?.currency ?? 'SAR';
    },

    async planKinds() {
      const plan = (await sql<{ o_code: string }>`SELECT o_code FROM plan_of_store(${storeId}::uuid)`.execute(tx)).rows[0]?.o_code;
      const code: PlanCode | undefined = PLAN_CODES.find((c) => c === plan);
      if (code === undefined) return { plan: 'starter', kinds: [] };
      const kinds = (await sql<{ kind: string }>`SELECT kind FROM plan_app_kinds WHERE plan_code = ${code} ORDER BY kind`.execute(tx)).rows.map((r) => r.kind).filter(isAppKind);
      return { plan: code, kinds: kinds satisfies readonly AppKind[] };
    },

    async installs() {
      const r = await sql<InstallRow>`SELECT ${COLUMNS} FROM app_installs WHERE store_id = ${storeId} ORDER BY app_id`.execute(tx);
      return r.rows.map(recordOf);
    },

    async lockInstall(appId) {
      const r = await sql<InstallRow>`SELECT ${COLUMNS} FROM app_installs WHERE store_id = ${storeId} AND app_id = ${appId} FOR UPDATE`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : recordOf(row);
    },

    async putInstall(record) {
      await sql`
        INSERT INTO app_installs (store_id, app_id, id, kind, method, state, settings, secret_hints, version, installed_at, updated_at)
        VALUES (${storeId}, ${record.appId}, ${record.id}::uuid, ${record.kind}, ${record.method}, ${record.state}, ${JSON.stringify(record.settings)}::jsonb, ${JSON.stringify(record.secretHints)}::jsonb, ${record.version}, ${record.installedAt}::timestamptz, ${record.updatedAt}::timestamptz)
        ON CONFLICT (store_id, app_id) DO UPDATE SET state = EXCLUDED.state, settings = '{}'::jsonb, secret_hints = '{}'::jsonb, version = EXCLUDED.version, installed_at = EXCLUDED.installed_at, updated_at = EXCLUDED.updated_at`.execute(tx);
    },

    async saveInstall(appId, patch, at) {
      await sql`
        UPDATE app_installs SET
          state = COALESCE(${patch.state ?? null}, state),
          settings = COALESCE(${patch.settings === undefined ? null : JSON.stringify(patch.settings)}::jsonb, settings),
          secret_hints = COALESCE(${patch.secretHints === undefined ? null : JSON.stringify(patch.secretHints)}::jsonb, secret_hints),
          version = version + 1, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId} AND app_id = ${appId}`.execute(tx);
    },

    async audit(who, line, at) {
      const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(who.id);
      await sql`
        INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, entity_id, details, created_at)
        VALUES (${storeId}, ${newId()}::uuid, ${isId ? who.id : null}::uuid, ${who.kind}, ${line.action}, 'app_install', ${line.entityId}::uuid, ${JSON.stringify(line.details)}::jsonb, ${at}::timestamptz)`.execute(tx);
    },

    async recordInbound(row) {
      const r = await sql`
        INSERT INTO app_inbound (store_id, id, app_id, kind, event_key, payload, received_at, next_attempt_at)
        VALUES (${storeId}, ${row.id}::uuid, ${row.appId}, ${row.kind}, ${row.eventKey}, ${JSON.stringify(row.payload)}::jsonb, ${row.receivedAt}::timestamptz, ${row.receivedAt}::timestamptz)
        ON CONFLICT (store_id, app_id, event_key) DO NOTHING`.execute(tx);
      return Number(r.numAffectedRows ?? 0) > 0;
    },

    async claimInbound(id, at) {
      // The wait before the next try grows with the tries: 30 seconds, one minute, two, ... an hour at most. Taking a row
      // moves its next try on, so a worker that dies with it hands it back after the wait.
      const r = await sql<{ app_id: string; attempts: number; payload: Record<string, unknown> }>`
        UPDATE app_inbound SET attempts = attempts + 1, next_attempt_at = ${at}::timestamptz + LEAST(interval '1 hour', interval '30 seconds' * power(2, attempts))
         WHERE store_id = ${storeId} AND id = ${id}::uuid AND status = 'pending' AND next_attempt_at <= ${at}::timestamptz
        RETURNING app_id, attempts, payload`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { id, appId: row.app_id, attempts: row.attempts, payload: row.payload };
    },

    async finishInbound(id, outcome, error, at) {
      await sql`UPDATE app_inbound SET status = ${outcome}, processed_at = ${at}::timestamptz, last_error = ${error} WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
    },

    async switchOnMethod(method, at) {
      // A store that never set the method gets it on; one that set it (on or off) keeps its own choice.
      await sql`
        INSERT INTO store_payment_methods (store_id, method, enabled, updated_at, version) VALUES (${storeId}, ${method}, true, ${at}::timestamptz, 1)
        ON CONFLICT (store_id, method) DO NOTHING`.execute(tx);
    },
  };
}
