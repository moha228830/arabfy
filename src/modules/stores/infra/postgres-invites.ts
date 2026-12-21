// InviteRepository on Postgres: the store's own transaction of postgres-stores.ts plus its invitations. A link names
// no store, so the store of a token is found through the platform role (which reads the table and writes none), by
// the hash of the token; everything after that is inside that store's own transaction, row level security on.
import { sql } from 'kysely';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { InviteRepository, InviteRow, InviteTransaction } from '../application/invite-ports.ts';
import { toStaffGroups } from '../domain/groups.ts';
import { translate } from './errors.ts';
import { storeTransaction } from './postgres-stores.ts';

interface InviteDbRow {
  readonly id: string;
  readonly email: string;
  readonly staff_groups: readonly string[];
  readonly created_at: Date;
  readonly expires_at: Date;
  readonly accepted_at: Date | null;
  readonly revoked_at: Date | null;
}

const COLUMNS = sql`id, email, staff_groups, created_at, expires_at, accepted_at, revoked_at`;

function toRow(row: InviteDbRow): InviteRow {
  return {
    id: row.id,
    email: row.email,
    groups: toStaffGroups(row.staff_groups),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at ?? undefined,
    revokedAt: row.revoked_at ?? undefined,
  };
}

function inviteTransaction(tx: Tx, storeId: string, clock: Clock): InviteTransaction {
  return {
    ...storeTransaction(tx, storeId, clock),

    async staffLimit() {
      const r = await sql<{ cap: number | null }>`SELECT o_max_staff AS cap FROM plan_of_store(${storeId}::uuid)`.execute(tx);
      return r.rows[0]?.cap ?? null;
    },

    async lockStaff() {
      // The very lock the plan's trigger takes before it counts, so both judge one after the other.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`plans.staff:${storeId}`}, 0))`.execute(tx);
    },

    async openInvites(now) {
      const r = await sql<InviteDbRow>`
        SELECT ${COLUMNS} FROM store_invites
         WHERE store_id = ${storeId} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ${now}
         ORDER BY created_at, id`.execute(tx);
      return r.rows.map(toRow);
    },

    async insertInvite(invite) {
      // An invitation that lapsed unused still holds its address in the one-open-per-address index: retire it.
      await sql`
        UPDATE store_invites SET revoked_at = ${invite.at}
         WHERE store_id = ${storeId} AND email = ${invite.email} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at <= ${invite.at}`.execute(tx);
      await sql`
        INSERT INTO store_invites (store_id, id, email, staff_groups, token_hash, invited_by, created_at, expires_at)
        VALUES (${storeId}, ${invite.id}, ${invite.email}, ${[...invite.groups]}::text[], ${invite.tokenHash}, ${invite.invitedBy}, ${invite.at}, ${invite.expiresAt})`.execute(tx);
    },

    async inviteById(id) {
      const r = await sql<InviteDbRow>`SELECT ${COLUMNS} FROM store_invites WHERE store_id = ${storeId} AND id = ${id}`.execute(tx);
      return r.rows[0] === undefined ? undefined : toRow(r.rows[0]);
    },

    async inviteByHash(tokenHash) {
      const r = await sql<InviteDbRow>`SELECT ${COLUMNS} FROM store_invites WHERE store_id = ${storeId} AND token_hash = ${tokenHash}`.execute(tx);
      return r.rows[0] === undefined ? undefined : toRow(r.rows[0]);
    },

    async revokeInvite(id, at) {
      const r = await sql`
        UPDATE store_invites SET revoked_at = ${at}
         WHERE store_id = ${storeId} AND id = ${id} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ${at}`.execute(tx);
      return Number(r.numAffectedRows ?? 0) === 1;
    },

    async spendInvite(id, by, at) {
      const r = await sql`
        UPDATE store_invites SET accepted_at = ${at}, accepted_by = ${by}
         WHERE store_id = ${storeId} AND id = ${id} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ${at}`.execute(tx);
      return Number(r.numAffectedRows ?? 0) === 1;
    },
  };
}

export function createPostgresInvites(db: Database, clock: Clock = systemClock): InviteRepository {
  return {
    async inStore(storeId, fn) {
      try {
        return await db.withStore(storeId, (tx) => fn(inviteTransaction(tx, storeId, clock)));
      } catch (error) {
        throw translate(error);
      }
    },

    async storeOfToken(tokenHash) {
      const r = await db.withPlatform((tx) => sql<{ store_id: string }>`SELECT store_id FROM store_invites WHERE token_hash = ${tokenHash}`.execute(tx));
      return r.rows[0]?.store_id;
    },
  };
}
