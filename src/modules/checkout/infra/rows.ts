// Database rows read back as the module's typed values. Postgres hands `bigint`
// columns back as text, and a `numeric` percent as text: both stay exact here.
import { AppError } from '../../../kernel/errors.ts';
import type { CouponListed, CouponRecord, VariantFacts, ZoneRecord } from '../application/ports.ts';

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

export interface CouponRow {
  readonly id: string;
  readonly code: string;
  readonly kind: string;
  readonly percent: string | null;
  readonly amount: string | null;
  readonly max_uses: number | null;
  readonly expires_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export interface ListedCouponRow extends CouponRow {
  readonly used_count: number;
}

export function couponOf(row: CouponRow): CouponRecord {
  if (row.kind !== 'percent' && row.kind !== 'fixed') throw new AppError('internal', 'checkout.coupon_malformed');
  return {
    id: row.id,
    code: row.code,
    kind: row.kind,
    percent: row.percent,
    amountMinor: row.amount === null ? null : BigInt(row.amount),
    maxUses: row.max_uses,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listedCouponOf(row: ListedCouponRow): CouponListed {
  return { ...couponOf(row), usedCount: row.used_count };
}
