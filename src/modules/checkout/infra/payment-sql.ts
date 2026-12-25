// A store's payment methods on Postgres (spec 18.3): the rows of store_payment_methods, and what the order's pricing
// and the checkout page need of them. A method with no row is not in the answer: the registry's default stands for it.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { isPaymentMethod, type PaymentSetup } from '../../orders/index.ts';
import type { MethodRow } from '../application/ports.ts';

interface Row {
  method: string;
  enabled: boolean;
  min_total: string | null;
  max_total: string | null;
  fee: string;
  version: number;
}

export async function methodRows(tx: Tx, storeId: string): Promise<readonly MethodRow[]> {
  const r = await sql<Row>`
    SELECT method, enabled, min_total_minor::text AS min_total, max_total_minor::text AS max_total, fee_minor::text AS fee, version
      FROM store_payment_methods WHERE store_id = ${storeId}`.execute(tx);
  return r.rows.flatMap((row) =>
    isPaymentMethod(row.method)
      ? [{ method: row.method, enabled: row.enabled, minTotalMinor: row.min_total === null ? null : BigInt(row.min_total), maxTotalMinor: row.max_total === null ? null : BigInt(row.max_total), feeMinor: BigInt(row.fee), version: row.version }]
      : [],
  );
}

/** What the registry's rules and the store's rows need to decide what a shopper may pay with. A gateway counts once the store installed an app that takes the method and switched it on (spec 18.4); a paused one hides the method. */
export async function paymentSetup(tx: Tx, storeId: string): Promise<PaymentSetup> {
  const settings = await sql<{ ar: string; en: string }>`SELECT manual_payment_instructions AS ar, manual_payment_instructions_en AS en FROM order_settings WHERE store_id = ${storeId}`.execute(tx);
  const row = settings.rows[0];
  const gateway = await sql<{ present: boolean }>`SELECT EXISTS (SELECT 1 FROM app_installs WHERE store_id = ${storeId} AND kind = 'payment' AND state = 'enabled') AS present`.execute(tx);
  return { hasInstructions: (row?.ar ?? '').trim() !== '' || (row?.en ?? '').trim() !== '', hasGateway: gateway.rows[0]?.present === true, terms: await methodRows(tx, storeId) };
}

/** Writes one method's row, whole; the version counts the saves. */
export async function saveMethodRow(tx: Tx, storeId: string, row: Omit<MethodRow, 'version'>, at: Date): Promise<void> {
  await sql`
    INSERT INTO store_payment_methods (store_id, method, enabled, min_total_minor, max_total_minor, fee_minor, updated_at, version)
    VALUES (${storeId}, ${row.method}, ${row.enabled}, ${row.minTotalMinor?.toString() ?? null}::bigint, ${row.maxTotalMinor?.toString() ?? null}::bigint, ${row.feeMinor.toString()}::bigint, ${at}::timestamptz, 1)
    ON CONFLICT (store_id, method) DO UPDATE SET enabled = EXCLUDED.enabled, min_total_minor = EXCLUDED.min_total_minor, max_total_minor = EXCLUDED.max_total_minor,
      fee_minor = EXCLUDED.fee_minor, updated_at = EXCLUDED.updated_at, version = store_payment_methods.version + 1`.execute(tx);
}

/** The older columns of the cash-on-delivery fee (checkout_settings), which a version still running reads. */
export async function writeOlderFee(tx: Tx, storeId: string, settings: { readonly enabled: boolean; readonly feeMinor: bigint }, at: Date): Promise<void> {
  await sql`
    INSERT INTO checkout_settings (store_id, cod_fee_enabled, cod_fee_amount, updated_at)
    VALUES (${storeId}, ${settings.enabled}, ${settings.feeMinor.toString()}::bigint, ${at}::timestamptz)
    ON CONFLICT (store_id) DO UPDATE SET cod_fee_enabled = EXCLUDED.cod_fee_enabled, cod_fee_amount = EXCLUDED.cod_fee_amount, updated_at = EXCLUDED.updated_at`.execute(tx);
}
