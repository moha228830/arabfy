// What the reports use cases need from the outside, implemented in infra/.
import type { Cell } from '../../export/index.ts';
import type { Day, Range } from '../domain/reports.ts';

export type Row = Readonly<Record<string, string>>;

export interface Scope {
  readonly storeId: string;
  readonly zone: string;
  readonly range: Range;
  readonly lang: 'ar' | 'en';
}

export interface ReportReader {
  /** The store's currency and whether it is registered for tax. */
  storeFacts(storeId: string): Promise<{ readonly currency: string; readonly taxRegistered: boolean }>;
  /** Per local day, the sums of the sales, refunds and customer columns of the hour buckets. */
  days(scope: Scope): Promise<readonly (Row & { readonly day: Day })[]>;
  payments(scope: Scope): Promise<readonly Row[]>;
  carriers(scope: Scope): Promise<readonly Row[]>;
  items(scope: Scope, kind: 'product' | 'variant' | 'collection' | 'discount' | 'customer', limit: number): Promise<readonly Row[]>;
  /** Per local month and rate. */
  tax(scope: Scope): Promise<readonly Row[]>;
}

export type ExportStatus = 'queued' | 'running' | 'ready' | 'failed' | 'expired';

export interface ExportJob {
  readonly id: string;
  readonly storeId: string;
  readonly kind: string;
  readonly lang: 'ar' | 'en';
  readonly from: Day | undefined;
  readonly to: Day | undefined;
  readonly by: 'day' | 'week' | 'month';
  readonly status: ExportStatus;
  readonly filename: string;
  readonly objectKey: string;
  readonly linkSecret: string;
  readonly createdAt: Date;
  readonly expiresAt: Date | undefined;
}

export interface NewExportJob {
  readonly id: string;
  readonly storeId: string;
  readonly kind: string;
  readonly lang: 'ar' | 'en';
  readonly from: Day | undefined;
  readonly to: Day | undefined;
  readonly by: 'day' | 'week' | 'month';
  readonly linkSecret: string;
  readonly requestedBy: string;
  readonly createdAt: Date;
}

export interface ExportJobStore {
  /** False when the store already has an export waiting or being made. */
  create(job: NewExportJob): Promise<boolean>;
  latest(storeId: string, kind: string): Promise<ExportJob | undefined>;
  find(storeId: string, id: string): Promise<ExportJob | undefined>;
  /** The waiting exports (and those a stopped worker left running since `staleBefore`), oldest first. */
  waiting(staleBefore: Date, limit: number): Promise<readonly { readonly storeId: string; readonly id: string }[]>;
  /** Takes one: undefined when another worker did. */
  claim(storeId: string, id: string, now: Date, staleBefore: Date): Promise<ExportJob | undefined>;
  ready(storeId: string, id: string, file: { readonly filename: string; readonly objectKey: string; readonly at: Date; readonly expiresAt: Date }): Promise<void>;
  failed(storeId: string, id: string, code: string, at: Date): Promise<void>;
  due(now: Date, limit: number): Promise<readonly { readonly storeId: string; readonly id: string }[]>;
  /** Marks a ready export expired; `orphan` is its file when no other ready export of the store shares it. */
  expire(storeId: string, id: string): Promise<{ readonly orphan: string | undefined }>;
}

/** The files of the exports: the object store of the pictures. */
export interface ExportFiles {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
}

/** The rows of the products, orders and shoppers files, a page at a time (the export module's own columns). */
export interface ListSource {
  headers(kind: 'products' | 'orders' | 'shoppers', lang: 'ar' | 'en'): readonly string[];
  page(storeId: string, kind: 'products' | 'orders' | 'shoppers', cursor: string | undefined, limit: number): Promise<{ readonly rows: readonly (readonly Cell[])[]; readonly next: string | undefined }>;
}
