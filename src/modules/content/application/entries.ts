// Content entries (spec 9.4): the rows of a type, in the order the merchant
// sets, each validated against the type's field definitions. A write holds a
// share lock on the type, so a schema change cannot slip in between the check
// and the insert; a schema change holds the lock exclusively.
import { markerOf, refuseAi, requireOwnDraft, type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { toApi, toStored, type Json } from '../domain/entry-values.ts';
import { LIMITS } from '../domain/field-defs.ts';
import { guard, type ContentContext } from './context.ts';
import { ENTRY_STATUSES, type ContentTransaction, type EntryRecord, type EntryStatus, type TypeRecord } from './ports.ts';

export interface EntryView {
  readonly id: string;
  readonly type: string;
  readonly status: EntryStatus;
  readonly position: number;
  readonly values: Readonly<Record<string, Json>>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdByJob?: string | undefined;
}

export interface NewEntryInput {
  readonly values: Readonly<Record<string, unknown>>;
  readonly status?: string | undefined;
  readonly position?: number | undefined;
}

export interface EntryListQuery {
  readonly status?: string | undefined;
  readonly page?: number | undefined;
  readonly pageSize?: number | undefined;
}

export interface EntryPage {
  readonly items: readonly EntryView[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

const POSITION_MAX = 1_000_000;

function viewOf(type: TypeRecord, entry: EntryRecord): EntryView {
  return {
    id: entry.id,
    type: type.handle,
    status: entry.status,
    position: entry.position,
    values: toApi(type.fields, entry.values),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    ...(entry.createdByJob === undefined ? {} : { createdByJob: entry.createdByJob }),
  };
}

export function checkStatus(status: string | undefined, fallback: EntryStatus): EntryStatus {
  if (status === undefined) return fallback;
  const found = ENTRY_STATUSES.find((s) => s === status);
  if (found === undefined) throw new AppError('invalid', 'content.status_invalid');
  return found;
}

function checkPosition(position: number | undefined): number | undefined {
  if (position === undefined) return undefined;
  if (!Number.isInteger(position) || position < 0 || position > POSITION_MAX) throw new AppError('invalid', 'content.position_invalid');
  return position;
}

async function lockedType(tx: ContentTransaction, handle: string): Promise<TypeRecord> {
  const type = await tx.lockType(handle, 'share');
  if (type === undefined) throw new AppError('not_found', 'content.type_not_found');
  return type;
}

async function theEntry(tx: ContentTransaction, type: TypeRecord, id: string): Promise<EntryRecord> {
  const entry = await tx.entry(type.id, id);
  if (entry === undefined) throw new AppError('not_found', 'content.entry_not_found');
  return entry;
}

export async function listEntries(ctx: ContentContext, actor: Actor | undefined, handle: string, query: EntryListQuery): Promise<EntryPage> {
  const who = guard(actor, 'read_content');
  const status = query.status === undefined ? undefined : checkStatus(query.status, 'draft');
  const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), LIMITS.pageSize);
  const page = Math.max(query.page ?? 1, 1);
  return ctx.repository.inStore(who.storeId, async (tx) => {
    const type = await tx.type(handle);
    if (type === undefined) throw new AppError('not_found', 'content.type_not_found');
    const found = await tx.entries(type.id, { status, limit: pageSize, offset: (page - 1) * pageSize });
    return { items: found.items.map((e) => viewOf(type, e)), page, pageSize, total: found.total };
  });
}

export async function getEntry(ctx: ContentContext, actor: Actor | undefined, handle: string, id: string): Promise<EntryView> {
  const who = guard(actor, 'read_content');
  return ctx.repository.inStore(who.storeId, async (tx) => {
    const type = await tx.type(handle);
    if (type === undefined) throw new AppError('not_found', 'content.type_not_found');
    return viewOf(type, await theEntry(tx, type, id));
  });
}

export async function createEntry(ctx: ContentContext, actor: Actor | undefined, handle: string, input: NewEntryInput): Promise<EntryView> {
  const who = guard(actor, 'write_content', { ai: true });
  const status = checkStatus(input.status, 'draft');
  // What the AI makes is a draft, whatever it asks for (spec 12.5).
  if (who.kind === 'ai_job' && status !== 'draft') refuseAi(who);
  const given = checkPosition(input.position);
  return ctx.repository.inStore(who.storeId, async (tx) => {
    const type = await lockedType(tx, handle);
    const values = toStored(type.fields, input.values);
    const existing = await tx.entries(type.id, { limit: 1, offset: 0 });
    if (existing.total >= LIMITS.entriesPerType) throw new AppError('limit', 'content.entry_limit', { details: { max: LIMITS.entriesPerType } });
    const at = ctx.clock.now();
    const entry = { id: ctx.newId(), typeId: type.id, status, position: given ?? (await tx.nextPosition(type.id)), values, at, createdByJob: markerOf(who) };
    await tx.insertEntry(entry);
    return viewOf(type, { ...entry, createdAt: at, updatedAt: at });
  });
}

export async function updateEntry(ctx: ContentContext, actor: Actor | undefined, handle: string, id: string, input: NewEntryInput): Promise<EntryView> {
  const who = guard(actor, 'write_content', { ai: true });
  const given = checkPosition(input.position);
  return ctx.repository.inStore(who.storeId, async (tx) => {
    const type = await lockedType(tx, handle);
    const current = await theEntry(tx, type, id);
    requireOwnDraft(who, current);
    if (who.kind === 'ai_job' && input.status !== undefined && input.status !== 'draft') refuseAi(who);
    const change = {
      status: checkStatus(input.status, current.status),
      position: given ?? current.position,
      values: toStored(type.fields, input.values),
      at: ctx.clock.now(),
    };
    await tx.updateEntry(current.id, change);
    return viewOf(type, { ...current, status: change.status, position: change.position, values: change.values, updatedAt: change.at });
  });
}

export async function deleteEntry(ctx: ContentContext, actor: Actor | undefined, handle: string, id: string): Promise<void> {
  const who = guard(actor, 'write_content');
  await ctx.repository.inStore(who.storeId, async (tx) => {
    const type = await lockedType(tx, handle);
    await tx.deleteEntry((await theEntry(tx, type, id)).id);
  });
}
