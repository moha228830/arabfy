// OpenPlanUpgradeRequest (application/upgrade-request-port.ts) on Postgres.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { OpenPlanUpgradeRequest } from '../application/upgrade-request-port.ts';

export const openPlanUpgradeRequest: OpenPlanUpgradeRequest<Tx> = async (tx, { id, accountId, source, name, need, at }) => {
  const made = await sql`
    INSERT INTO service_requests (id, kind, status, account_id, source, name, phone, need, created_at, updated_at)
    VALUES (${id}::uuid, 'plan-upgrade', 'pending', ${accountId}::uuid, ${source}, ${name}, NULL, ${need}, ${at}::timestamptz, ${at}::timestamptz)
    ON CONFLICT (account_id) WHERE kind = 'plan-upgrade' AND status <> 'closed' DO NOTHING`.execute(tx);
  return Number(made.numAffectedRows ?? 0) === 1 ? 'created' : 'exists';
};
