// Database rows read back as the module's typed values. Postgres hands `bigint`
// columns back as text, and a `numeric` percent as text: both stay exact here.
import { AppError } from '../../../kernel/errors.ts';
import { sql } from 'kysely';
import type { DiscountKind, DiscountScope } from '../domain/discounts.ts';
import type { CouponRecord, VariantFacts, ZoneRecord } from '../application/ports.ts';

export interface VariantRow {
  readonly id: string;
  readonly product_id: string;
  readonly handle: string;
  readonly published: boolean;
  readonly title_ar: string;
  readonly title_en: string;
  readonly variant_title_ar: string;
  readonly variant_title_en: string;
  readonly sku: string | null;
  readonly price_amount: string;
  readonly available: number | null;
  readonly image_src: string | null;
  readonly preorder: boolean;
  readonly preorder_expected_on: string | null;
  readonly sold_by_weight: boolean;
  readonly quantity_step: number;
  readonly min_quantity: number;
  readonly max_quantity: number | null;
  readonly unit_ar: string;
  readonly unit_en: string;
  readonly weight_grams: number | null;
}

export function variantOf(row: VariantRow): VariantFacts {
  return {
    variantId: row.id,
    productId: row.product_id,
    productHandle: row.handle,
    published: row.published,
    titleAr: row.title_ar,
    titleEn: row.title_en,
    variantTitleAr: row.variant_title_ar,
    variantTitleEn: row.variant_title_en,
    sku: row.sku,
    priceMinor: BigInt(row.price_amount),
    available: row.available,
    imageSrc: row.image_src,
    preorder: row.preorder,
    preorderExpectedOn: row.preorder_expected_on,
    rule: { soldByWeight: row.sold_by_weight, step: row.quantity_step, min: row.min_quantity, max: row.max_quantity },
    unitAr: row.unit_ar,
    unitEn: row.unit_en,
    weightGrams: row.weight_grams,
  };
}

export interface ZoneRow {
  readonly id: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly fee_amount: string;
  readonly free_threshold: string | null;
  readonly active: boolean;
  readonly archived_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export function zoneOf(row: ZoneRow): ZoneRecord {
  return {
    id: row.id,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    feeMinor: BigInt(row.fee_amount),
    freeThresholdMinor: row.free_threshold === null ? null : BigInt(row.free_threshold),
    active: row.active,
    archived: row.archived_at !== null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The columns of a discount the code reads; `COUPON_COLUMNS` selects exactly these. */
export interface CouponRow {
  readonly id: string;
  readonly code: string | null;
  readonly title: string;
  readonly kind: string;
  readonly percent: string | null;
  readonly amount: string | null;
  readonly buy_quantity: number | null;
  readonly get_quantity: number | null;
  readonly get_percent: string | null;
  readonly scope: string;
  readonly scope_ids: readonly string[];
  readonly combinable: boolean;
  readonly automatic: boolean;
  readonly active: boolean;
  readonly max_uses: number | null;
  readonly used_count: number;
  readonly starts_at: Date | null;
  readonly expires_at: Date | null;
  readonly min_subtotal: string | null;
  readonly min_quantity: number | null;
  readonly first_order_only: boolean;
  readonly segment_id: string | null;
  readonly per_customer_limit: number | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export const COUPON_COLUMNS = sql.raw(`id, code, title, kind, percent::text AS percent, amount::text AS amount, buy_quantity, get_quantity, get_percent::text AS get_percent,
  scope, scope_ids::text[] AS scope_ids, combinable, automatic, active, max_uses, used_count, starts_at, expires_at, min_subtotal::text AS min_subtotal, min_quantity,
  first_order_only, segment_id, per_customer_limit, created_at, updated_at`);

function kindOf(kind: string): DiscountKind {
  if (kind === 'percent' || kind === 'fixed' || kind === 'free_shipping' || kind === 'buy_x_get_y') return kind;
  throw new AppError('internal', 'checkout.coupon_malformed');
}

function scopeOf(scope: string): DiscountScope {
  if (scope === 'order' || scope === 'collections' || scope === 'products') return scope;
  throw new AppError('internal', 'checkout.coupon_malformed');
}

export function couponOf(row: CouponRow): CouponRecord {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    kind: kindOf(row.kind),
    percent: row.percent,
    amountMinor: row.amount === null ? null : BigInt(row.amount),
    buyQuantity: row.buy_quantity,
    getQuantity: row.get_quantity,
    getPercent: row.get_percent,
    scope: scopeOf(row.scope),
    scopeIds: row.scope_ids,
    combinable: row.combinable,
    automatic: row.automatic,
    active: row.active,
    maxUses: row.max_uses,
    usedCount: row.used_count,
    startsAt: row.starts_at,
    expiresAt: row.expires_at,
    minSubtotalMinor: row.min_subtotal === null ? null : BigInt(row.min_subtotal),
    minQuantity: row.min_quantity,
    firstOrderOnly: row.first_order_only,
    segmentId: row.segment_id,
    perCustomerLimit: row.per_customer_limit,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
