// Database rows read back as the module's typed values, and the database's own
// refusals turned into the module's errors.
import { AppError } from '../../../kernel/errors.ts';
import { isFieldType, isItemType, type FieldDef } from '../domain/field-defs.ts';
import { isFormKind } from '../domain/forms.ts';
import { ENTRY_STATUSES, type EntryRecord, type EntryStatus, type MailStatus, type PageRecord, type SubmissionRecord, type TypeRecord } from '../application/ports.ts';

/** The marker of a row an AI job made, present only on such a row. */
function marker(job: string | null): { readonly createdByJob?: string } {
  return job === null ? {} : { createdByJob: job };
}

function corrupt(what: string): AppError {
  return new AppError('internal', 'content.unreadable_row', { details: { what } });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, what: string): string {
  if (typeof value !== 'string') throw corrupt(what);
  return value;
}

/** The stored field definitions. The database refuses any other shape, so this only narrows the type. */
export function readDefs(raw: unknown): readonly FieldDef[] {
  if (!Array.isArray(raw)) throw corrupt('field_defs');
  const items: readonly unknown[] = raw;
  return items.map((item) => {
    if (!isRecord(item)) throw corrupt('field_def');
    const type = item['type'];
    if (!isFieldType(type)) throw corrupt('field_type');
    const common = {
      key: str(item['key'], 'key'),
      labelAr: str(item['labelAr'], 'labelAr'),
      labelEn: str(item['labelEn'], 'labelEn'),
      required: item['required'] === true,
      hidden: item['hidden'] === true,
    };
    const refType = item['refType'];
    // A definition made before the target type was asked for has none; it reads as it was written.
    const target = typeof refType === 'string' ? { refType } : {};
    if (type !== 'list') return { ...common, type, ...target };
    const itemType = item['itemType'];
    if (!isItemType(itemType)) throw corrupt('item_type');
    return { ...common, type, itemType, ...target };
  });
}

export interface TypeRow {
  readonly id: string;
  readonly handle: string;
  readonly name_ar: string;
  readonly name_en: string;
  readonly field_defs: unknown;
  readonly entry_count: number;
  readonly created_at: Date;
  readonly created_by_job: string | null;
}

export function toTypeRecord(row: TypeRow): TypeRecord {
  return { id: row.id, handle: row.handle, nameAr: row.name_ar, nameEn: row.name_en, fields: readDefs(row.field_defs), entryCount: row.entry_count, createdAt: row.created_at, ...marker(row.created_by_job) };
}

export interface EntryRow {
  readonly id: string;
  readonly type_id: string;
  readonly status: string;
  readonly position: number;
  readonly field_values: unknown;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly created_by_job: string | null;
}

function toStatus(value: string): EntryStatus {
  const status = ENTRY_STATUSES.find((s) => s === value);
  if (status === undefined) throw corrupt('status');
  return status;
}

export function toEntryRecord(row: EntryRow): EntryRecord {
  return {
    id: row.id,
    typeId: row.type_id,
    status: toStatus(row.status),
    position: row.position,
    values: isRecord(row.field_values) ? row.field_values : {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...marker(row.created_by_job),
  };
}

export interface PageRow {
  readonly id: string;
  readonly handle: string;
  readonly status: string;
  readonly title_ar: string;
  readonly title_en: string;
  readonly body_ar: string;
  readonly body_en: string;
  readonly template: string;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly created_by_job: string | null;
}

export function toPageRecord(row: PageRow): PageRecord {
  return {
    id: row.id,
    handle: row.handle,
    status: toStatus(row.status),
    titleAr: row.title_ar,
    titleEn: row.title_en,
    bodyAr: row.body_ar,
    bodyEn: row.body_en,
    template: row.template,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...marker(row.created_by_job),
  };
}

export interface SubmissionRow {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly message: string;
  readonly mail_status: string;
  readonly created_at: Date;
}

const MAIL_STATUSES: readonly MailStatus[] = ['pending', 'sent', 'no_recipient', 'failed'];

export function toSubmissionRecord(row: SubmissionRow): SubmissionRecord {
  const mailStatus = MAIL_STATUSES.find((s) => s === row.mail_status);
  if (mailStatus === undefined || !isFormKind(row.kind)) throw corrupt('submission');
  return { id: row.id, kind: row.kind, name: row.name, email: row.email, phone: row.phone, message: row.message, mailStatus, createdAt: row.created_at };
}

const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';

/** The module's error for a refusal by the database (the triggers of migration 0012), or the error itself. */
export function translate(error: unknown): unknown {
  if (error instanceof AppError) return error;
  if (typeof error !== 'object' || error === null) return error;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  const constraint = 'constraint' in error && typeof error.constraint === 'string' ? error.constraint : undefined;
  const message = 'message' in error && typeof error.message === 'string' ? error.message : '';
  if (code === UNIQUE_VIOLATION && constraint === 'content_types_handle_key') return new AppError('conflict', 'content.type_exists', { cause: error });
  if (code === CHECK_VIOLATION && message.startsWith('content_types.limit')) return new AppError('limit', 'content.type_limit', { cause: error });
  if (code === CHECK_VIOLATION && message.startsWith('content_entries.limit')) return new AppError('limit', 'content.entry_limit', { cause: error });
  return error;
}
