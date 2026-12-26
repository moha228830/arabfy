// Add-ons of a product (spec 18.5): read them, and replace them whole. The ids a merchant sends back are kept, so a
// shopper's cart that names an option keeps working after an edit; what an order already holds is a copy and is never touched.
import { requireOwnDraft, type Actor } from '../../../kernel/actor.ts';
import { checkGroups, type AddonGroup, type AddonGroupInput } from '../domain/addons.ts';
import { announceProduct, asActor, productOf, type CatalogContext } from './context.ts';

export function getAddons(ctx: CatalogContext, actor: Actor | undefined, productId: string): Promise<readonly AddonGroup[]> {
  return asActor(ctx, actor, 'read_products', async (tx) => {
    await productOf(tx, productId);
    return tx.addonGroups(productId);
  });
}

export async function setAddons(ctx: CatalogContext, actor: Actor | undefined, productId: string, groups: readonly AddonGroupInput[]): Promise<readonly AddonGroup[]> {
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    requireOwnDraft(by, await productOf(tx, productId));
    const current = await tx.addonGroups(productId);
    const known = { groups: new Set(current.map((g) => g.id)), options: new Set(current.flatMap((g) => g.options.map((o) => o.id))) };
    const write = checkGroups(groups, known, ctx.newId);
    await tx.replaceAddons(productId, write);
    await tx.updateProduct(productId, {}, at);
    await announceProduct(tx, await productOf(tx, productId), 'updated');
    return tx.addonGroups(productId);
  });
}
