// Delete and copy a product (spec 18.2, CAT-11). A product an order names is never deleted, because the order
// lines point at its variants: it is archived, which takes it off sale and keeps everything. A copy is a draft of
// its own: new handle, marked title, the options and the prices, and no stock, SKU or pictures (a SKU is one
// variant's, and a picture file attaches to one product).
import type { Actor } from '../../../kernel/actor.ts';
import type { ProductView } from '../domain/model.ts';
import { announceProduct, asActor, productOf, type CatalogContext } from './context.ts';
import type { CatalogTransaction, NewVariant } from './ports.ts';

const MAX_HANDLE = 200;
const MAX_TITLE = 200;

export type DeleteOutcome = { readonly outcome: 'deleted' } | { readonly outcome: 'archived' };

export function deleteProduct(ctx: CatalogContext, actor: Actor | undefined, productId: string): Promise<DeleteOutcome> {
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx) => {
    const product = await productOf(tx, productId);
    if (await tx.productHasOrders(productId)) {
      if (product.status !== 'archived') {
        await tx.updateProduct(productId, { status: 'archived' }, at);
        await announceProduct(tx, await productOf(tx, productId), 'updated');
      }
      return { outcome: 'archived' };
    }
    await tx.deleteProducts([productId]);
    return { outcome: 'deleted' };
  });
}

/** `base-copy`, `base-copy-2`, ... the first one no product has. */
async function copyHandle(tx: CatalogTransaction, handle: string): Promise<string> {
  for (let n = 1; ; n += 1) {
    const suffix = n === 1 ? '-copy' : `-copy-${String(n)}`;
    const candidate = `${handle.slice(0, MAX_HANDLE - suffix.length)}${suffix}`;
    if (!(await tx.handleInUse(candidate))) return candidate;
  }
}

const marked = (title: string, mark: string): string => (title === '' ? '' : `${title.slice(0, MAX_TITLE - mark.length - 1)} ${mark}`);

export function duplicateProduct(ctx: CatalogContext, actor: Actor | undefined, productId: string): Promise<ProductView> {
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx) => {
    const source = await productOf(tx, productId);
    const id = ctx.newId();
    await tx.insertProduct({
      id,
      handle: await copyHandle(tx, source.handle),
      titleAr: marked(source.titleAr, '(نسخة)'),
      titleEn: marked(source.titleEn, '(copy)'),
      descriptionAr: source.descriptionAr,
      descriptionEn: source.descriptionEn,
      seoTitleAr: source.seoTitleAr,
      seoTitleEn: source.seoTitleEn,
      seoDescriptionAr: source.seoDescriptionAr,
      seoDescriptionEn: source.seoDescriptionEn,
      at,
    });
    // The copy's values are its own: the same names under new ids, and each variant follows its values.
    const renamed = new Map(source.options.flatMap((o) => o.valueIds.map((old) => [old, ctx.newId()] as const)));
    await tx.replaceOptions(id, source.options.map((o) => ({ ...o, valueIds: o.valueIds.map((old) => renamed.get(old) ?? old) })), at);
    const variants: NewVariant[] = source.variants.map((v) => ({
      id: ctx.newId(),
      position: v.position,
      titleAr: v.titleAr,
      titleEn: v.titleEn,
      optionValuesAr: v.optionValuesAr,
      optionValuesEn: v.optionValuesEn,
      optionValueIds: v.optionValueIds.map((old) => renamed.get(old) ?? old),
      priceMinor: BigInt(v.priceMinor),
      compareAtMinor: v.compareAtMinor === null ? null : BigInt(v.compareAtMinor),
    }));
    await tx.insertVariants(id, variants);
    const created = await productOf(tx, id);
    await announceProduct(tx, created, 'created', variants.map((v) => v.id));
    return created;
  });
}
