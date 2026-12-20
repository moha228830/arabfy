// Content types (spec 9.4): define, change, remove, and describe as a form.
// The rule that makes themes safe to change (CNT-2): a field a theme version
// reads, or the type itself, cannot be removed while the published version or a
// version a rollback can return to still reads it. The refusal names the
// versions. The merchant's ways out are to hide the field (it leaves the forms
// and stays readable) or to delete the old versions first.
import { markerOf, requireOwnDraft, type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { breakingChanges, checkHandle, checkName, parseFieldDefs, type FieldDef, type FieldDefInput, type SchemaChange } from '../domain/field-defs.ts';
import { describeForm, type FormDescription } from '../domain/form-description.ts';
import { versionsUsingField, versionsUsingType, type ThemeSourceFile, type VersionUse } from '../domain/theme-usage.ts';
import { guard, type ContentContext } from './context.ts';
import type { ContentTransaction, TypeRecord } from './ports.ts';

export interface TypeInput {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly fields: readonly FieldDefInput[];
}

export interface CreateTypeInput extends TypeInput {
  readonly handle: string;
}

export interface TypeView {
  readonly handle: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly fields: readonly FieldDef[];
  /** Every entry of the type, drafts and archived included. */
  readonly entryCount: number;
  readonly createdAt: Date;
  /** The AI job that made the type, when one did (spec 12.5). */
  readonly createdByJob?: string | undefined;
}

export function viewOfType(type: TypeRecord): TypeView {
  return { handle: type.handle, nameAr: type.nameAr, nameEn: type.nameEn, fields: type.fields, entryCount: type.entryCount, createdAt: type.createdAt, ...(type.createdByJob === undefined ? {} : { createdByJob: type.createdByJob }) };
}

async function theType(tx: ContentTransaction, handle: string): Promise<TypeRecord> {
  const type = await tx.type(handle);
  if (type === undefined) throw new AppError('not_found', 'content.type_not_found');
  return type;
}

export async function listTypes(ctx: ContentContext, actor: Actor | undefined): Promise<readonly TypeView[]> {
  const who = guard(actor, 'read_content', { ai: true });
  return ctx.repository.inStore(who.storeId, async (tx) => (await tx.types()).map(viewOfType));
}

export async function getType(ctx: ContentContext, actor: Actor | undefined, handle: string): Promise<TypeView> {
  const who = guard(actor, 'read_content', { ai: true });
  return ctx.repository.inStore(who.storeId, async (tx) => viewOfType(await theType(tx, handle)));
}

export async function describeTypeForm(ctx: ContentContext, actor: Actor | undefined, handle: string): Promise<FormDescription> {
  const who = guard(actor, 'read_content');
  return ctx.repository.inStore(who.storeId, async (tx) => describeForm(await theType(tx, handle)));
}

export async function createType(ctx: ContentContext, actor: Actor | undefined, input: CreateTypeInput): Promise<TypeView> {
  const who = guard(actor, 'write_content', { ai: true });
  const handle = checkHandle(input.handle);
  checkName(input.nameAr, input.nameEn);
  const fields = parseFieldDefs(input.fields);
  return ctx.repository.inStore(who.storeId, async (tx) => {
    if ((await tx.type(handle)) !== undefined) throw new AppError('conflict', 'content.type_exists');
    const at = ctx.clock.now();
    const record = { id: ctx.newId(), handle, nameAr: input.nameAr, nameEn: input.nameEn, fields, createdByJob: markerOf(who) };
    await tx.insertType({ ...record, at });
    return viewOfType({ ...record, entryCount: 0, createdAt: at });
  });
}

interface Blocked {
  readonly key: string;
  readonly change: SchemaChange['change'];
  readonly versions: readonly VersionUse[];
}

function blockedBy(changes: readonly SchemaChange[], sources: readonly ThemeSourceFile[], handle: string): readonly Blocked[] {
  return changes.flatMap((c) => {
    const versions = versionsUsingField(sources, handle, c.key);
    return versions.length === 0 ? [] : [{ key: c.key, change: c.change, versions }];
  });
}

export async function updateType(ctx: ContentContext, actor: Actor | undefined, handle: string, input: TypeInput): Promise<TypeView> {
  const who = guard(actor, 'write_content', { ai: true });
  checkName(input.nameAr, input.nameEn);
  const fields = parseFieldDefs(input.fields);
  return ctx.repository.inStore(who.storeId, async (tx) => {
    const type = await tx.lockType(handle, 'update');
    if (type === undefined) throw new AppError('not_found', 'content.type_not_found');
    requireOwnDraft(who, type);
    const changes = breakingChanges(type.fields, fields);
    if (changes.length > 0) {
      const blocked = blockedBy(changes, await tx.themeSources(), handle);
      if (blocked.length > 0) throw new AppError('conflict', 'content.field_in_use', { details: { fields: blocked } });
      // Nothing reads them: the values no field describes any more go with the field.
      for (const change of changes) await tx.stripField(type.id, change.key);
    }
    await tx.updateType(type.id, { nameAr: input.nameAr, nameEn: input.nameEn, fields });
    return viewOfType({ ...type, nameAr: input.nameAr, nameEn: input.nameEn, fields });
  });
}

export async function deleteType(ctx: ContentContext, actor: Actor | undefined, handle: string): Promise<void> {
  const who = guard(actor, 'write_content');
  await ctx.repository.inStore(who.storeId, async (tx) => {
    const type = await tx.lockType(handle, 'update');
    if (type === undefined) throw new AppError('not_found', 'content.type_not_found');
    const versions = versionsUsingType(await tx.themeSources(), handle);
    if (versions.length > 0) throw new AppError('conflict', 'content.type_in_use', { details: { versions } });
    await tx.deleteType(type.id);
  });
}
