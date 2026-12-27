// StoreRepository on Postgres through the kernel's withStore (the app role, row
// level security on, one transaction) and withPlatform (the reads that cross
// stores: an account's stores, whether it is a member here, what the worker must
// delete). The rules themselves (the life cycle, the 90 days of a deleted name,
// one owner, one default location) are the database's; this file says which
// function to call and turns its refusals into the module's errors.
//
// The application role cannot read or write `stores`: it calls the SECURITY
// DEFINER functions of migration 0008, which refuse any store but the one the
// transaction was opened for.
import { sql } from 'kysely';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import { appendEvent } from '../../../kernel/events/append.ts';
import type { StoreRepository, StoreTransaction } from '../application/ports.ts';
import type { RoleStatements } from '../application/role-ports.ts';
import { grantedScopes } from '../domain/roles.ts';
import { translate } from './errors.ts';
import { toListing, toMemberRecord, toProfileRecord, type ProfileRow, toStatus, toStoreRecord, toGroups, toRole, type MemberRow, type StoreRow } from './rows.ts';
import { roleStatements } from './role-sql.ts';

/** The custom scopes an account holds in the store `s.id`, as one array (spec 18.13). */
const roleScopesOf = (accountId: string) => sql`(SELECT array_agg(DISTINCT sc) FROM store_member_roles mr JOIN store_roles r ON r.store_id = mr.store_id AND r.id = mr.role_id CROSS JOIN unnest(r.scopes) AS sc WHERE mr.store_id = s.id AND mr.account_id = ${accountId})`;

export function storeTransaction(tx: Tx, storeId: string, clock: Clock): StoreTransaction & RoleStatements {
  const memberRows = (accountId?: string) =>
    sql<MemberRow>`
      SELECT account_id, role, staff_groups, created_at,
             ARRAY(SELECT mr.role_id::text FROM store_member_roles mr WHERE mr.store_id = store_members.store_id AND mr.account_id = store_members.account_id ORDER BY 1) AS role_ids
      FROM store_members
      WHERE store_id = ${storeId} ${accountId === undefined ? sql`` : sql`AND account_id = ${accountId}`}
      ORDER BY (role = 'owner') DESC, created_at, account_id`.execute(tx);

  return {
    ...roleStatements(tx, storeId),

    async createStore(s) {
      await sql`SELECT create_store(${s.id}, ${s.name}, ${s.subdomain}, ${s.currency}, ${s.locale}, ${s.ownerAccountId},
                                    ${s.locationId}, ${s.locationName}, ${s.at}::timestamptz)`.execute(tx);
    },

    async store() {
      const r = await sql<StoreRow>`
        SELECT id, name, subdomain, status, currency, default_locale, starred, paused_at, owner_account_id, created_at, closed_at, closed_from FROM current_store()`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toStoreRecord(row);
    },

    async rename(name) {
      await sql`SELECT rename_store(${storeId}, ${name})`.execute(tx);
    },

    async updateProfile(patch) {
      const logo = patch.logoMediaId;
      if (logo !== undefined) {
        const found = await sql`SELECT 1 FROM media_objects WHERE store_id = ${storeId} AND id::text = ${logo} AND kind = 'image'`.execute(tx);
        if (found.rows.length === 0) return false;
      }
      await sql`
        UPDATE store_profile
           SET name_ar = COALESCE(${patch.nameAr ?? null}, name_ar),
               name_en = COALESCE(${patch.nameEn ?? null}, name_en),
               whatsapp = CASE WHEN ${patch.whatsapp !== undefined} THEN NULLIF(${patch.whatsapp ?? ''}, '') ELSE whatsapp END,
               logo_media_id = CASE WHEN ${logo !== undefined} THEN ${logo ?? null}::uuid ELSE logo_media_id END,
               updated_at = ${clock.now()}::timestamptz
         WHERE store_id = ${storeId}`.execute(tx);
      return true;
    },

    async profile() {
      const r = await sql<ProfileRow>`
        SELECT name_ar, name_en, description_ar, description_en, currency, locales, primary_locale, logo_media_id, logo_content_type
          FROM pub_stores_profile WHERE store_id = ${storeId}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toProfileRecord(row);
    },

    async saveProfile(save, at) {
      const logo = save.logoMediaId;
      if (logo !== null) {
        const found = await sql`SELECT 1 FROM media_objects WHERE store_id = ${storeId} AND id::text = ${logo} AND kind = 'image'`.execute(tx);
        if (found.rows.length === 0) return false;
      }
      await sql`
        UPDATE store_profile
           SET name_ar = ${save.nameAr}, name_en = ${save.nameEn},
               description_ar = ${save.descriptionAr}, description_en = ${save.descriptionEn},
               locales = ${[...save.locales]}::text[], primary_locale = ${save.primaryLocale},
               logo_media_id = ${logo}::uuid, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId}`.execute(tx);
      return true;
    },

    async setStarred(starred) {
      await sql`SELECT star_store(${storeId}, ${starred})`.execute(tx);
    },

    async setPaused(paused, at) {
      await sql`SELECT pause_store(${storeId}, ${paused}, ${at}::timestamptz)`.execute(tx);
    },

    async changeSubdomain(subdomain, at) {
      await sql`SELECT change_store_subdomain(${storeId}, ${subdomain}, ${at}::timestamptz)`.execute(tx);
    },

    async move(to, caller, at) {
      await sql`SELECT move_store(${storeId}, ${to}, ${caller}, ${at}::timestamptz)`.execute(tx);
    },

    async members() {
      return (await memberRows()).rows.map(toMemberRecord);
    },

    async member(accountId) {
      const row = (await memberRows(accountId)).rows[0];
      return row === undefined ? undefined : toMemberRecord(row);
    },

    async addStaff(accountId, groups, at) {
      await sql`
        INSERT INTO store_members (store_id, account_id, role, staff_groups, created_at)
        VALUES (${storeId}, ${accountId}, 'staff', ${[...groups]}::text[], ${at})`.execute(tx);
    },

    async setGroups(accountId, groups) {
      await sql`UPDATE store_members SET staff_groups = ${[...groups]}::text[]
                WHERE store_id = ${storeId} AND account_id = ${accountId}`.execute(tx);
    },

    async removeMember(accountId) {
      await sql`DELETE FROM store_members WHERE store_id = ${storeId} AND account_id = ${accountId}`.execute(tx);
    },

    async audit(e) {
      await sql`
        INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, entity_id, details, created_at)
        VALUES (${storeId}, ${e.id}, ${e.actorId ?? null}, ${e.actorKind}, ${e.action}, ${e.entityType}, ${e.entityId},
                ${JSON.stringify(e.details)}::jsonb, ${e.at})`.execute(tx);
    },

    async appendEvent(event) {
      await appendEvent(tx, event, clock);
    },
  };
}

export function createPostgresStores(db: Database, clock: Clock = systemClock): StoreRepository {
  return {
    async inStore(storeId, fn) {
      try {
        return await db.withStore(storeId, (tx) => fn(storeTransaction(tx, storeId, clock)));
      } catch (error) {
        throw translate(error);
      }
    },

    async listForAccount(accountId) {
      const r = await db.withPlatform((tx) =>
        sql<StoreRow & { role: string; staff_groups: readonly string[] | null; role_scopes: readonly string[] | null; require_mfa: boolean | null }>`
          SELECT s.id, s.name, s.subdomain, s.status, s.currency, s.default_locale, s.starred, s.paused_at, s.owner_account_id, s.created_at, s.closed_at, s.closed_from, m.role, m.staff_groups,
                 ${roleScopesOf(accountId)} AS role_scopes,
                 (SELECT x.require_mfa FROM store_security x WHERE x.store_id = s.id) AS require_mfa
          FROM store_members AS m JOIN stores AS s ON s.id = m.store_id
          WHERE m.account_id = ${accountId} AND s.status <> 'deleted'
          ORDER BY s.starred DESC, s.created_at DESC, s.id DESC`.execute(tx),
      );
      return r.rows.map(toListing);
    },

    async accessOf(accountId, storeId) {
      const r = await db.withPlatform((tx) =>
        sql<{ status: string; role: string | null; staff_groups: readonly string[] | null; role_scopes: readonly string[] | null; require_mfa: boolean | null }>`
          SELECT s.status, m.role, m.staff_groups, ${roleScopesOf(accountId)} AS role_scopes,
                 (SELECT x.require_mfa FROM store_security x WHERE x.store_id = s.id) AS require_mfa
          FROM stores AS s LEFT JOIN store_members AS m ON m.store_id = s.id AND m.account_id = ${accountId}
          WHERE s.id = ${storeId}`.execute(tx),
      );
      const row = r.rows[0];
      if (row === undefined) return undefined;
      const membership = row.role === null ? undefined : { role: toRole(row.role), groups: toGroups(row.staff_groups ?? []), roleScopes: grantedScopes(row.role_scopes ?? []) };
      return { status: toStatus(row.status), membership, requiresMfa: row.require_mfa === true };
    },

    async statusOf(storeId) {
      const r = await db.withPlatform((tx) => sql<{ status: string }>`SELECT status FROM stores WHERE id = ${storeId}`.execute(tx));
      const row = r.rows[0];
      return row === undefined ? undefined : toStatus(row.status);
    },

    async closedUpTo(cutoff) {
      const r = await db.withPlatform((tx) =>
        sql<{ id: string }>`
          SELECT id FROM stores WHERE status = 'closed' AND closed_at <= ${cutoff}::timestamptz
          ORDER BY closed_at, id`.execute(tx),
      );
      return r.rows.map((row) => row.id);
    },
  };
}
