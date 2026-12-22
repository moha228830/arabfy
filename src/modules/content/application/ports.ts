// What the content use cases need from outside (spec 5): one store's rows, the
// theme files that tell a type whether it is in use, the mail to the store, and
// the directory that says which store a host is. Postgres and the mail log
// implement them in infra/; a test can replace each.
import type { FieldDef } from '../domain/field-defs.ts';
import type { FormKind, Submission } from '../domain/forms.ts';
import type { ThemeSourceFile } from '../domain/theme-usage.ts';
import type { Stored } from '../domain/entry-values.ts';

export interface TypeRecord {
  readonly id: string;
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

export type EntryStatus = 'draft' | 'active' | 'archived';
export const ENTRY_STATUSES: readonly EntryStatus[] = ['draft', 'active', 'archived'];

export interface EntryRecord {
  readonly id: string;
  readonly typeId: string;
  readonly status: EntryStatus;
  readonly position: number;
  readonly values: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdByJob?: string | undefined;
}

export interface NewEntry {
  readonly id: string;
  readonly typeId: string;
  readonly status: EntryStatus;
  readonly position: number;
  readonly values: Stored;
  readonly at: Date;
  readonly createdByJob?: string | undefined;
}

export type PageStatus = EntryStatus;

export interface PageRecord {
  readonly id: string;
  readonly handle: string;
  readonly status: PageStatus;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly bodyAr: string;
  readonly bodyEn: string;
  /** The theme template the page uses: `page`, or a variant such as `page.faq`. */
  readonly template: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdByJob?: string | undefined;
}

export interface NewPage extends Omit<PageRecord, 'createdAt' | 'updatedAt'> {
  readonly at: Date;
}

export interface PageChange {
  readonly titleAr: string;
  readonly titleEn: string;
  readonly bodyAr: string;
  readonly bodyEn: string;
  readonly template: string;
  readonly status: PageStatus;
  readonly at: Date;
}

export interface EntryQuery {
  readonly status?: EntryStatus | undefined;
  readonly limit: number;
  readonly offset: number;
}

export interface SubmissionRecord extends Submission {
  readonly id: string;
  readonly mailStatus: MailStatus;
  readonly createdAt: Date;
}

export type MailStatus = 'pending' | 'sent' | 'no_recipient' | 'failed';

export interface NewSubmission extends Submission {
  readonly id: string;
  readonly ipHash: string;
  readonly at: Date;
}

/** Everything the use cases do to one store's content, inside one transaction. */
export interface ContentTransaction {
  types(): Promise<readonly TypeRecord[]>;
  type(handle: string): Promise<TypeRecord | undefined>;
  /** Locks the type's row until the transaction ends: `update` before changing its schema, `share` before writing an entry. */
  lockType(handle: string, mode: 'update' | 'share'): Promise<TypeRecord | undefined>;
  insertType(type: Omit<TypeRecord, 'createdAt' | 'entryCount'> & { readonly at: Date }): Promise<void>;
  /** The entries an AI job made, oldest first. */
  jobEntries(jobId: string): Promise<readonly EntryRecord[]>;
  page(handle: string): Promise<PageRecord | undefined>;
  insertPage(page: NewPage): Promise<void>;
  updatePage(id: string, change: PageChange): Promise<void>;
  /** The pages an AI job made, oldest first. */
  jobPages(jobId: string): Promise<readonly PageRecord[]>;
  /** Pages an AI job made that are still drafts, oldest first, at most `limit`: what the merchant is asked to approve. */
  aiDraftPages(limit: number): Promise<readonly PageRecord[]>;
  updateType(id: string, change: { readonly nameAr: string; readonly nameEn: string; readonly fields: readonly FieldDef[] }): Promise<void>;
  /** Removes the type and every entry of it. */
  deleteType(id: string): Promise<void>;
  /** The Liquid files of the published version and of every version a rollback can return to. */
  themeSources(): Promise<readonly ThemeSourceFile[]>;
  /** Drops one field's value from every entry of the type. */
  stripField(typeId: string, key: string): Promise<void>;

  entries(typeId: string, query: EntryQuery): Promise<{ readonly items: readonly EntryRecord[]; readonly total: number }>;
  entry(typeId: string, id: string): Promise<EntryRecord | undefined>;
  nextPosition(typeId: string): Promise<number>;
  insertEntry(entry: NewEntry): Promise<void>;
  updateEntry(id: string, change: { readonly status: EntryStatus; readonly position: number; readonly values: Stored; readonly at: Date }): Promise<void>;
  deleteEntry(id: string): Promise<void>;

  /** Counts a hit in a fixed window and returns the count including this one. */
  countHit(scope: 'ip' | 'store', key: string, windowStart: Date): Promise<number>;
  /** The address the store's own mail goes to, and its name; none when the merchant has not set one. */
  storeContact(): Promise<{ readonly email: string | undefined; readonly name: string }>;
  insertSubmission(submission: NewSubmission): Promise<void>;
  setMailStatus(id: string, status: MailStatus): Promise<void>;
  submissions(query: { readonly limit: number; readonly offset: number }): Promise<{ readonly items: readonly SubmissionRecord[]; readonly total: number }>;
  deleteSubmission(id: string): Promise<boolean>;
}

export interface ContentRepository {
  /** One transaction on one store, row level security on. */
  inStore<T>(storeId: string, work: (tx: ContentTransaction) => Promise<T>): Promise<T>;
}

/** The notice to the merchant. The recipient is the store's own address: a use case passes `to` from the store, never from a form. */
export interface FormMail {
  readonly to: string;
  readonly storeName: string;
  readonly submission: Submission;
}

export interface FormMailer {
  send(mail: FormMail): Promise<void>;
}

export interface StoreDirectory {
  /** The store behind a subdomain, if the engine serves it. */
  resolve(subdomain: string): Promise<{ readonly id: string; readonly status: string } | undefined>;
}

export type { FormKind };
