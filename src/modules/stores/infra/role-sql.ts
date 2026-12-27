// The statements of roles and of the store's sign-in rule (spec 18.13), inside the store's own transaction, row level security on.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { RoleStatements } from '../application/role-ports.ts';
import { grantedScopes } from '../domain/roles.ts';

export function roleStatements(tx: Tx, storeId: string): RoleStatements {
  return {
    async roles() {
      const r = await sql<{ id: string; name: string; scopes: string[]; created_at: Date }>`
        SELECT id, name, scopes, created_at FROM store_roles WHERE store_id = ${storeId} ORDER BY lower(name), id`.execute(tx);
      return r.rows.map((row) => ({ id: row.id, name: row.name, scopes: grantedScopes(row.scopes), createdAt: row.created_at }));
    },

    async insertRole(role) {
      await sql`INSERT INTO store_roles (store_id, id, name, scopes, created_at, updated_at)
                VALUES (${storeId}, ${role.id}, ${role.name}, ${[...role.scopes]}::text[], ${role.at}, ${role.at})`.execute(tx);
    },

    async updateRole(role) {
      await sql`UPDATE store_roles SET name = ${role.name}, scopes = ${[...role.scopes]}::text[], updated_at = ${role.at}
                WHERE store_id = ${storeId} AND id = ${role.id}`.execute(tx);
    },

    async deleteRole(id) {
      await sql`DELETE FROM store_roles WHERE store_id = ${storeId} AND id = ${id}`.execute(tx);
    },

    async roleUsage(id, now) {
      const r = await sql<{ members: number; invites: number }>`
        SELECT (SELECT count(*)::int FROM store_member_roles WHERE store_id = ${storeId} AND role_id = ${id}) AS members,
               (SELECT count(*)::int FROM store_invites WHERE store_id = ${storeId} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ${now} AND ${id}::uuid = ANY (role_ids)) AS invites`.execute(tx);
      return r.rows[0] ?? { members: 0, invites: 0 };
    },

    async setMemberRoles(accountId, roleIds) {
      await sql`DELETE FROM store_member_roles WHERE store_id = ${storeId} AND account_id = ${accountId}`.execute(tx);
      for (const roleId of roleIds) {
        await sql`INSERT INTO store_member_roles (store_id, account_id, role_id) VALUES (${storeId}, ${accountId}, ${roleId})`.execute(tx);
      }
    },

    async lockStaff() {
      // The very lock the plan's trigger takes before it counts, so both judge one after the other.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`plans.staff:${storeId}`}, 0))`.execute(tx);
    },

    async requiresMfa() {
      const r = await sql<{ require_mfa: boolean }>`SELECT require_mfa FROM store_security WHERE store_id = ${storeId}`.execute(tx);
      return r.rows[0]?.require_mfa === true;
    },

    async setRequiresMfa(required, at) {
      await sql`INSERT INTO store_security (store_id, require_mfa, updated_at) VALUES (${storeId}, ${required}, ${at})
                ON CONFLICT (store_id) DO UPDATE SET require_mfa = EXCLUDED.require_mfa, updated_at = EXCLUDED.updated_at`.execute(tx);
    },
  };
}
