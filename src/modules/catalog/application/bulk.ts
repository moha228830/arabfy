// Bulk work on the product list (spec 9.1, BLK): change the status of many products, or move their prices by a percent.
// One transaction for the whole list, the same scope as changing one product, no AI job. A product that cannot take
// the change (it has no variant to sell, its new price would not fit, it is already there) is skipped and named with
// the reason; the others change. Money stays in minor units and the rounding is the one rule of domain/pricing.ts.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { ProductStatus } from '../domain/model.ts';
import { isProductStatus } from '../domain/model.ts';
import { adjustPrice, MAX_PRICE_MINOR, parsePercent } from '../domain/pricing.ts';
import { isUuid } from '../domain/stock.ts';
import { announceProduct, asActor, type CatalogContext } from './context.ts';
import { assertSellable } from './products.ts';

export const BULK_MAX_IDS = 200;

export type BulkAction =
  | { readonly kind: 'status'; readonly status: string }
  | { readonly kind: 'price'; /** A decimal text such as `10` or `-12.5`. */ readonly percent: string };

export type SkipReason = 'not_found' | 'unchanged' | 'needs_variant' | 'variants_stale' | 'no_variants' | 'price_too_large';

export interface BulkResult {
  readonly updated: readonly string[];
  readonly skipped: readonly { readonly id: string; readonly reason: SkipReason }[];
}

export async function bulkUpdate(
  ctx: CatalogContext,
  actor: Actor | undefined,
  input: { readonly ids: readonly string[]; readonly action: BulkAction },
): Promise<BulkResult> {
  const ids = [...new Set(input.ids)];
  if (ids.length === 0 || ids.length > BULK_MAX_IDS) throw new AppError('invalid', 'catalog.bulk_ids_invalid', { details: { max: BULK_MAX_IDS } });
  const { action } = input;
  let status: ProductStatus | undefined;
  let basisPoints: bigint | undefined;
  if (action.kind === 'status') {
    if (!isProductStatus(action.status)) throw new AppError('invalid', 'catalog.status_invalid');
    status = action.status;
  } else {
    basisPoints = parsePercent(action.percent);
    if (basisPoints === undefined) throw new AppError('invalid', 'catalog.percent_invalid');
  }
  const at = ctx.clock.now();

  return asActor(ctx, actor, 'write_products', async (tx) => {
    const updated: string[] = [];
    const skipped: { id: string; reason: SkipReason }[] = [];
    for (const id of ids) {
      const product = isUuid(id) ? await tx.product(id) : undefined;
      if (product === undefined) {
        skipped.push({ id, reason: 'not_found' });
        continue;
      }
      if (status !== undefined) {
        if (product.status === status) {
          skipped.push({ id, reason: 'unchanged' });
          continue;
        }
        if (status === 'active') {
          try {
            assertSellable(product);
          } catch (error) {
            if (!(error instanceof AppError)) throw error;
            skipped.push({ id, reason: error.code === 'catalog.variants_stale' ? 'variants_stale' : 'needs_variant' });
            continue;
          }
        }
        const version = await tx.updateProduct(id, { status }, at);
        await announceProduct(tx, { ...product, status, version }, 'updated');
        updated.push(id);
        continue;
      }
      if (basisPoints === undefined) continue;
      if (product.variants.length === 0) {
        skipped.push({ id, reason: 'no_variants' });
        continue;
      }
      const moved = product.variants.map((v) => ({
        id: v.id,
        price: adjustPrice(BigInt(v.priceMinor), basisPoints),
        compareAt: v.compareAtMinor === null ? null : adjustPrice(BigInt(v.compareAtMinor), basisPoints),
      }));
      if (moved.some((m) => m.price > MAX_PRICE_MINOR || (m.compareAt !== null && m.compareAt > MAX_PRICE_MINOR))) {
        skipped.push({ id, reason: 'price_too_large' });
        continue;
      }
      for (const m of moved) await tx.updateVariant(m.id, { priceMinor: m.price, compareAtMinor: m.compareAt });
      const version = await tx.updateProduct(id, {}, at);
      await announceProduct(tx, { ...product, version }, 'updated', moved.map((m) => m.id));
      updated.push(id);
    }
    return { updated, skipped };
  });
}
