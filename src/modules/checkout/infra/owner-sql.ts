// The writes of checkout's tables that other modules ask for (application/owner-ports.ts).
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { IssueSingleUseCode, SwitchOnPaymentMethod } from '../application/owner-ports.ts';

export const issueSingleUseCode: IssueSingleUseCode<Tx> = async (tx, storeId, { code, title, percent, expiresAt, productIds, at }) => {
  await sql`
    INSERT INTO coupons (store_id, id, code, title, kind, percent, max_uses, expires_at, scope, scope_ids, created_at, updated_at)
    VALUES (${storeId}, ${randomUUID()}, ${code}, ${title}, 'percent', ${percent}, 1, ${expiresAt}, 'products', ${[...productIds]}::uuid[], ${at}, ${at})
    ON CONFLICT DO NOTHING`.execute(tx);
};

export const switchOnPaymentMethod: SwitchOnPaymentMethod<Tx> = async (tx, storeId, method, at) => {
  await sql`
    INSERT INTO store_payment_methods (store_id, method, enabled, updated_at, version) VALUES (${storeId}, ${method}, true, ${at}::timestamptz, 1)
    ON CONFLICT (store_id, method) DO NOTHING`.execute(tx);
};
