// Custom content entries and pages from the pub_content_* views (spec 9.4, 11.3).
import type { Locale } from '../../domain/contract.ts';
import type { ContentEntryView, PageRequest, PageView, Paginated } from '../../domain/storefront-data.ts';
import { pickText, safeText } from './locale-text.ts';
import { clampPage, emptyPage, paginated } from './page-request.ts';
import type { FieldDecoder } from './postgres-fields.ts';
import type { RenderSession } from './render-session.ts';
import { PUBLISHED_VIEWS, type DataViews } from './views.ts';

const HANDLE_MAX = 200;

interface EntryRow {
  readonly id: string;
  readonly type_handle: string;
  readonly field_values: unknown;
}

interface PageRow {
  readonly handle: string;
  readonly title_ar: string;
  readonly title_en: string;
  readonly body_ar: string;
  readonly body_en: string;
  readonly template: string;
  readonly suggested: boolean;
}

export interface Content {
  contentEntries(type: string, page: PageRequest): Promise<Paginated<ContentEntryView>>;
  page(handle: string): Promise<PageView | undefined>;
}

export function createContent(session: RenderSession, locale: Locale, fields: FieldDecoder, views: DataViews = PUBLISHED_VIEWS): Content {
  return {
    async contentEntries(type, request) {
      const safe = safeText(type, HANDLE_MAX);
      if (safe === undefined || safe === '') return emptyPage(request);
      const clamped = clampPage(request);
      const counted = await session.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${views.entries} WHERE type_handle = $1`,
        [safe],
      );
      const total = counted.rows[0]?.n ?? 0;
      if (total === 0) return paginated(clamped, [], 0);
      const r = await session.query<EntryRow>(
        `SELECT id, type_handle, field_values FROM ${views.entries} WHERE type_handle = $1
          ORDER BY position, created_at, id LIMIT $2 OFFSET $3`,
        [safe, clamped.pageSize, clamped.offset],
      );
      const decoded = await fields.decode(r.rows.map((row) => row.field_values));
      const items = r.rows.map((row, index) => ({ id: row.id, type: row.type_handle, fields: decoded[index] ?? {} }));
      return paginated(clamped, items, total);
    },

    async page(handle) {
      const safe = safeText(handle, HANDLE_MAX);
      if (safe === undefined || safe === '') return undefined;
      const r = await session.query<PageRow>(
        `SELECT handle, title_ar, title_en, body_ar, body_en, template, ${views.suggested('p')} FROM ${views.pages} p WHERE handle = $1`,
        [safe],
      );
      const row = r.rows[0];
      if (row === undefined) return undefined;
      return {
        handle: row.handle,
        title: pickText(locale, row.title_ar, row.title_en),
        body: pickText(locale, row.body_ar, row.body_en),
        template: row.template,
        suggested: row.suggested,
      };
    },
  };
}
