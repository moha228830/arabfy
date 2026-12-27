// The background exports (spec 18.10): the merchant asks, a job makes the CSV a page at a time (no transaction stays open
// for the whole run), puts it in the object store, and hands out a signed link that ends after ten minutes; the file is
// deleted after seven days. The right to the data is asked when the export is asked and when it is listed.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { isCurrencyCode, type CurrencyCode } from '../../../kernel/money/currencies.ts';
import { formatMoney, money } from '../../../kernel/money/money.ts';
import { newId } from '../../../kernel/ids.ts';
import { BOM, EXPORT_KINDS, EXPORT_SCOPE, cellText, parseExportKind, type Cell, type ExportKind } from '../../export/index.ts';
import { headerOf } from '../domain/csv-labels.ts';
import { parseReportKind, type Period } from '../domain/reports.ts';
import type { ExportFiles, ExportJob, ExportJobStore, ListSource, Row } from './ports.ts';
import type { ReportService, ReportView } from './service.ts';

/** How long a download link works. */
export const LINK_MINUTES = 10;
/** How long a made file is kept. */
export const KEEP_DAYS = 7;
/** A running export older than this belonged to a worker that stopped: another takes it. */
export const STALE_MINUTES = 30;
export const PAGE_SIZE = 2000;

export interface ExportRequest {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly by?: Period | undefined;
  readonly lang?: 'ar' | 'en' | undefined;
}

export interface ExportView {
  readonly id: string;
  readonly kind: string;
  readonly status: ExportJob['status'];
  readonly filename: string;
  readonly createdAt: Date;
  readonly expiresAt: Date | null;
  /** A link that works for ten minutes; null until the file is ready. */
  readonly downloadPath: string | null;
}

export interface Download {
  readonly filename: string;
  readonly bytes: Uint8Array;
}

export interface ReportExportService {
  request(actor: Actor | undefined, kind: string, request: ExportRequest): Promise<ExportView>;
  latest(actor: Actor | undefined, kind: string): Promise<ExportView | null>;
  download(storeId: string, id: string, expires: string, signature: string): Promise<Download>;
  /** Makes the waiting exports; returns how many it made. */
  runDue(limit?: number): Promise<number>;
  /** Deletes the files whose seven days are over. */
  sweep(limit?: number): Promise<number>;
}

export interface ReportExportDeps {
  readonly jobs: ExportJobStore;
  readonly files: ExportFiles;
  readonly lists: ListSource;
  readonly reports: ReportService;
  readonly clock?: Clock;
  readonly pageSize?: number;
}

const MINUTE = 60_000;

/** The store's own lists as export kinds. They are prefixed: «products» is also the name of a report. */
export const LIST_EXPORT_KINDS = EXPORT_KINDS.map((kind) => `list-${kind}`);

const listOf = (kind: string): ExportKind | undefined => (kind.startsWith('list-') ? parseExportKind(kind.slice('list-'.length)) : undefined);

/** Which right the file needs: the list files the right that reads the same data in the panel, every report `read_reports`. */
export function scopeOfExport(kind: string): Scope | undefined {
  const list = listOf(kind);
  if (list !== undefined) return EXPORT_SCOPE[list];
  return parseReportKind(kind) === undefined ? undefined : 'read_reports';
}

function allowed(actor: Actor | undefined, kind: string): Actor {
  const scope = scopeOfExport(kind);
  if (scope === undefined) throw new AppError('not_found', 'reports.kind_unknown');
  if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
  return requireScope(actor, actor.storeId, scope);
}

const gone = (): AppError => new AppError('not_found', 'reports.link_invalid');
const line = (cells: readonly Cell[]): string => `${cells.map(cellText).join(',')}\r\n`;

const sign = (secret: string, id: string, expires: string): string => createHmac('sha256', secret).update(`${id}.${expires}`).digest('hex');

/** One cell of a report file. An amount is our own digits, so a negative one stays a number: the formula guard is for text people typed. */
function cellOfColumn(type: string, value: string | undefined, currency: CurrencyCode): string {
  if (value === undefined) return '';
  if (type === 'money') return formatMoney(money(BigInt(value), currency));
  if (type === 'number') return String(BigInt(value));
  return cellText(value);
}

function reportCsv(view: ReportView, lang: 'ar' | 'en'): string[] {
  if (!isCurrencyCode(view.currency)) throw new AppError('internal', 'reports.currency_unknown');
  const currency = view.currency;
  const header = line(view.columns.map((c) => headerOf(c.key, lang)));
  return [header, ...view.rows.map((row: Row) => `${view.columns.map((c) => cellOfColumn(c.type, row[c.key], currency)).join(',')}\r\n`)];
}

export function createReportExportService(deps: ReportExportDeps): ReportExportService {
  const clock = deps.clock ?? systemClock;
  const pageSize = deps.pageSize ?? PAGE_SIZE;

  function view(job: ExportJob): ExportView {
    const now = clock.now().getTime();
    let downloadPath: string | null = null;
    if (job.status === 'ready' && job.expiresAt !== undefined && job.expiresAt.getTime() > now) {
      const expires = String(Math.min(now + LINK_MINUTES * MINUTE, job.expiresAt.getTime()));
      downloadPath = `/v1/report-exports/${job.storeId}/${job.id}/file?expires=${expires}&signature=${sign(job.linkSecret, job.id, expires)}`;
    }
    return { id: job.id, kind: job.kind, status: job.status, filename: job.filename, createdAt: job.createdAt, expiresAt: job.expiresAt ?? null, downloadPath };
  }

  /** The text of the file as parts; each page of a list is read and formatted before the next is asked for. */
  async function contents(job: ExportJob): Promise<string[]> {
    const list = listOf(job.kind);
    if (list === undefined) {
      // The right was asked when the export was; the job reads as the store.
      const reader: Actor = { kind: 'owner', id: job.id, storeId: job.storeId, scopes: new Set(['read_reports']) };
      const report = await deps.reports.read(reader, job.kind, { from: job.from, to: job.to, by: job.by, lang: job.lang });
      return reportCsv(report, job.lang);
    }
    const parts = [line(deps.lists.headers(list, job.lang))];
    let cursor: string | undefined;
    do {
      const page = await deps.lists.page(job.storeId, list, cursor, pageSize);
      parts.push(page.rows.map(line).join(''));
      cursor = page.next;
    } while (cursor !== undefined);
    return parts;
  }

  const staleBefore = (): Date => new Date(clock.now().getTime() - STALE_MINUTES * MINUTE);

  return {
    async request(actor, kind, request) {
      const who = allowed(actor, kind);
      const lang = request.lang ?? 'ar';
      const id = newId();
      const createdAt = clock.now();
      // A bad range is said now, not by the worker later.
      if (parseReportKind(kind) !== undefined) await deps.reports.read({ ...who, scopes: new Set(['read_reports']) }, kind, { from: request.from, to: request.to, by: request.by, lang });
      const made = await deps.jobs.create({ id, storeId: who.storeId, kind, lang, from: request.from, to: request.to, by: request.by ?? 'day', linkSecret: randomBytes(32).toString('hex'), requestedBy: who.id, createdAt });
      if (!made) throw new AppError('conflict', 'reports.export_busy');
      const job = await deps.jobs.find(who.storeId, id);
      if (job === undefined) throw new AppError('internal', 'reports.export_lost');
      return view(job);
    },

    async latest(actor, kind) {
      const who = allowed(actor, kind);
      const job = await deps.jobs.latest(who.storeId, kind);
      return job === undefined ? null : view(job);
    },

    async download(storeId, id, expires, signature) {
      const job = await deps.jobs.find(storeId, id);
      if (job === undefined) throw gone();
      const wanted = Buffer.from(sign(job.linkSecret, job.id, expires));
      const given = Buffer.from(signature);
      if (wanted.length !== given.length || !timingSafeEqual(wanted, given)) throw gone();
      const now = clock.now().getTime();
      if (!(Number(expires) > now) || job.status !== 'ready' || job.expiresAt === undefined || job.expiresAt.getTime() <= now) throw gone();
      const bytes = await deps.files.get(job.objectKey);
      if (bytes === undefined) throw gone();
      return { filename: job.filename, bytes };
    },

    async runDue(limit = 5) {
      let made = 0;
      for (const { storeId, id } of await deps.jobs.waiting(staleBefore(), limit)) {
        const job = await deps.jobs.claim(storeId, id, clock.now(), staleBefore());
        if (job === undefined) continue;
        try {
          const bytes = Buffer.from(`${BOM}${(await contents(job)).join('')}`, 'utf8');
          const objectKey = `${storeId}/${createHash('sha256').update(bytes).digest('hex')}`;
          await deps.files.put(objectKey, bytes);
          const at = clock.now();
          await deps.jobs.ready(storeId, id, { filename: `${listOf(job.kind) ?? job.kind}-${at.toISOString().slice(0, 10)}.csv`, objectKey, at, expiresAt: new Date(at.getTime() + KEEP_DAYS * 24 * 60 * MINUTE) });
          made += 1;
        } catch (error) {
          await deps.jobs.failed(storeId, id, error instanceof AppError ? error.code : 'export_failed', clock.now());
          throw error;
        }
      }
      return made;
    },

    async sweep(limit = 100) {
      let done = 0;
      for (const { storeId, id } of await deps.jobs.due(clock.now(), limit)) {
        const { orphan } = await deps.jobs.expire(storeId, id);
        if (orphan !== undefined) await deps.files.delete(orphan);
        done += 1;
      }
      return done;
    },
  };
}

