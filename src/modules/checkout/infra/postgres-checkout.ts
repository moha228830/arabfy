// CheckoutRepository on Postgres through the kernel's withStore (the app role, row
// level security on, one transaction), and the same data methods bound to a
// transaction the ORDER opened, for the `CheckoutHold`. The rules themselves (the
// code unique per store, a coupon held once per order, the limits of a cart line)
// are the database's, in migration 0016.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { CheckoutRepository, CheckoutTx, HoldDataFactory } from '../application/ports.ts';
import { abandonedMethods } from './abandoned-sql.ts';
import { cartMethods } from './cart-sql.ts';
import { translate } from './errors.ts';
import { holdMethods } from './hold-sql.ts';
import { merchantMethods } from './merchant-sql.ts';
import { shippingMerchantMethods } from './shipping-merchant-sql.ts';

export function checkoutMethods(tx: Tx, storeId: string): CheckoutTx {
  return { ...holdMethods(tx, storeId), ...cartMethods(tx, storeId), ...merchantMethods(tx, storeId), ...abandonedMethods(tx, storeId), ...shippingMerchantMethods(tx, storeId) };
}

/** What `createCheckoutHold` is given: the pricing's statements on the order's own transaction. */
export const postgresHoldData: HoldDataFactory<Tx> = (tx, storeId) => holdMethods(tx, storeId);

export function createPostgresCheckout(db: Database): CheckoutRepository {
  return {
    async inStore(storeId, fn) {
      try {
        return await db.withStore(storeId, (tx) => fn(checkoutMethods(tx, storeId)));
      } catch (error) {
        throw translate(error);
      }
    },

    async storesWithIdleCarts(before) {
      const rows = await db.withPlatform(async (tx) => (await sql<{ store_id: string }>`SELECT DISTINCT store_id FROM carts WHERE updated_at < ${before}::timestamptz ORDER BY store_id`.execute(tx)).rows);
      return rows.map((row) => row.store_id);
    },

    async storesWithAbandonableCarts(before) {
      const rows = await db.withPlatform(
        async (tx) =>
          (await sql<{ store_id: string }>`SELECT DISTINCT store_id FROM carts WHERE has_contact AND abandoned_at IS NULL AND updated_at < ${before}::timestamptz ORDER BY store_id`.execute(tx)).rows,
      );
      return rows.map((row) => row.store_id);
    },
  };
}
