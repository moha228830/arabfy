// RecordMarketingConsent (application/consent-port.ts) on Postgres.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { RecordMarketingConsent } from '../application/consent-port.ts';

export const recordMarketingConsent: RecordMarketingConsent<Tx> = async (tx, storeId, target, value, source, at) => {
  if ('customerId' in target) {
    await sql`UPDATE customers SET marketing_consent = ${value}, marketing_consent_source = ${source}, marketing_consent_at = ${at}, updated_at = ${at} WHERE store_id = ${storeId} AND id = ${target.customerId} AND erased_at IS NULL AND marketing_consent <> ${value}`.execute(tx);
    return;
  }
  await sql`
    UPDATE customers c SET marketing_consent = ${value}, marketing_consent_source = ${source}, marketing_consent_at = ${at}, updated_at = ${at}
      FROM orders o
     WHERE o.store_id = ${storeId} AND o.id = ${target.orderId} AND c.store_id = o.store_id AND c.id = o.customer_id AND c.erased_at IS NULL AND c.marketing_consent <> ${value}`.execute(tx);
};
