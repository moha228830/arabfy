// Custom fields (spec 18.5): definitions per collection, and the values a product holds. A value is judged against its
// definition here, then written to the typed column of that type; a definition's type never changes (delete and make again).
import { AppError } from '../../../kernel/errors.ts';
import { requireOwnDraft, type Actor } from '../../../kernel/actor.ts';
import { checkDef, checkValue, MAX_DEFS_PER_COLLECTION, type FieldChoice, type FieldDef, type FieldDefInput, type FieldValue } from '../domain/fields.ts';
import { announceProduct, asActor, productOf, type CatalogContext } from './context.ts';
import type { CatalogTx } from './ports.ts';

export interface FieldDefUpdate {
  readonly nameAr?: string | undefined;
  readonly nameEn?: string | undefined;
  readonly choices?: readonly FieldChoice[] | undefined;
  readonly filterable?: boolean | undefined;
}

async function requireCollection(tx: CatalogTx, collectionId: string): Promise<void> {
  if ((await tx.collection(collectionId)) === undefined) throw new AppError('not_found', 'catalog.collection_not_found');
}

async function defOf(tx: CatalogTx, id: string): Promise<FieldDef> {
  const def = await tx.fieldDef(id);
  if (def === undefined) throw new AppError('not_found', 'catalog.field_not_found');
  return def;
}

export function listFieldDefs(ctx: CatalogContext, actor: Actor | undefined, collectionId: string | undefined): Promise<readonly FieldDef[]> {
  return asActor(ctx, actor, 'read_products', (tx) => tx.fieldDefs(collectionId));
}

export async function createFieldDef(ctx: CatalogContext, actor: Actor | undefined, collectionId: string, input: FieldDefInput): Promise<FieldDef> {
  const checked = checkDef(input);
  return asActor(ctx, actor, 'write_products', async (tx) => {
    await requireCollection(tx, collectionId);
    const have = await tx.fieldDefs(collectionId);
    if (have.length >= MAX_DEFS_PER_COLLECTION) throw new AppError('limit', 'catalog.field_limit', { details: { max: MAX_DEFS_PER_COLLECTION } });
    const id = ctx.newId();
    await tx.insertFieldDef({ id, collectionId, position: have.length === 0 ? 0 : Math.max(...have.map((d) => d.position)) + 1, ...checked });
    return defOf(tx, id);
  });
}

export function updateFieldDef(ctx: CatalogContext, actor: Actor | undefined, defId: string, input: FieldDefUpdate): Promise<FieldDef> {
  return asActor(ctx, actor, 'write_products', async (tx) => {
    const current = await defOf(tx, defId);
    // The key and the type stay: a theme reads the field by its key, and every value was checked against the type.
    const checked = checkDef({ key: current.key, type: current.type, nameAr: input.nameAr ?? current.nameAr, nameEn: input.nameEn ?? current.nameEn, choices: input.choices ?? current.choices, filterable: input.filterable ?? current.filterable });
    await tx.updateFieldDef(defId, { nameAr: checked.nameAr, nameEn: checked.nameEn, choices: checked.choices, filterable: checked.filterable });
    return defOf(tx, defId);
  });
}

export function deleteFieldDef(ctx: CatalogContext, actor: Actor | undefined, defId: string): Promise<void> {
  return asActor(ctx, actor, 'write_products', async (tx) => {
    await defOf(tx, defId);
    await tx.deleteFieldDef(defId);
  });
}

export function getFieldValues(ctx: CatalogContext, actor: Actor | undefined, productId: string): Promise<readonly FieldValue[]> {
  return asActor(ctx, actor, 'read_products', async (tx) => {
    await productOf(tx, productId);
    return tx.fieldValues(productId);
  });
}

export interface FieldValueInput {
  readonly defId: string;
  /** null clears the value. */
  readonly value: string | number | boolean | null;
}

/** Sets the values named and clears those sent as null; a definition not named is left as it is. */
export function setFieldValues(ctx: CatalogContext, actor: Actor | undefined, productId: string, values: readonly FieldValueInput[]): Promise<readonly FieldValue[]> {
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    requireOwnDraft(by, await productOf(tx, productId));
    for (const item of values) {
      const def = await defOf(tx, item.defId);
      await tx.setFieldValue(productId, def, item.value === null ? null : checkValue(def, item.value));
    }
    await tx.updateProduct(productId, {}, at);
    await announceProduct(tx, await productOf(tx, productId), 'updated');
    return tx.fieldValues(productId);
  });
}
