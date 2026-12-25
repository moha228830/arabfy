// Seeds discounts of every kind straight into the table, for the tests of the engine on a real database.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';

export interface DiscountSeed {
  readonly code?: string | null;
  readonly title?: string;
  readonly kind: 'percent' | 'fixed' | 'free_shipping' | 'buy_x_get_y';
  readonly percent?: string;
  readonly amountMinor?: bigint;
  readonly buyQuantity?: number;
  readonly getQuantity?: number;
  readonly getPercent?: string;
  readonly scope?: 'order' | 'collections' | 'products';
  readonly scopeIds?: readonly string[];
  readonly combinable?: boolean;
  readonly automatic?: boolean;
  readonly active?: boolean;
  readonly maxUses?: number;
  readonly startsAt?: Date;
  readonly expiresAt?: Date;
  readonly minSubtotalMinor?: bigint;
  readonly minQuantity?: number;
  readonly firstOrderOnly?: boolean;
  readonly segmentId?: string;
  readonly perCustomerLimit?: number;
  readonly createdAt?: Date;
}

export async function seedDiscount(admin: pg.Pool, storeId: string, d: DiscountSeed): Promise<string> {
  const id = randomUUID();
  const automatic = d.automatic === true;
  await admin.query(
    `INSERT INTO coupons (store_id, id, code, title, kind, percent, amount, buy_quantity, get_quantity, get_percent, scope, scope_ids, combinable, automatic, active,
                          max_uses, starts_at, expires_at, min_subtotal, min_quantity, first_order_only, segment_id, per_customer_limit, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid[], $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, coalesce($24, now()))`,
    [
      storeId,
      id,
      automatic ? null : (d.code ?? `C-${id.slice(0, 8)}`),
      d.title ?? (automatic ? 'auto' : ''),
      d.kind,
      d.percent ?? null,
      d.amountMinor?.toString() ?? null,
      d.buyQuantity ?? null,
      d.getQuantity ?? null,
      d.getPercent ?? null,
      d.scope ?? 'order',
      [...(d.scopeIds ?? [])],
      d.combinable ?? false,
      automatic,
      d.active ?? true,
      d.maxUses ?? null,
      d.startsAt ?? null,
      d.expiresAt ?? null,
      d.minSubtotalMinor?.toString() ?? null,
      d.minQuantity ?? null,
      d.firstOrderOnly ?? false,
      d.segmentId ?? null,
      d.perCustomerLimit ?? null,
      d.createdAt ?? null,
    ],
  );
  return id;
}

export async function usedCount(admin: pg.Pool, couponId: string): Promise<number> {
  const r = await admin.query<{ used_count: number }>('SELECT used_count FROM coupons WHERE id = $1', [couponId]);
  return r.rows[0]?.used_count ?? -1;
}

export async function customerUsed(admin: pg.Pool, couponId: string, phone: string): Promise<number> {
  const r = await admin.query<{ used: number }>('SELECT used FROM discount_customer_uses WHERE coupon_id = $1 AND phone = $2', [couponId, phone]);
  return r.rows[0]?.used ?? 0;
}
