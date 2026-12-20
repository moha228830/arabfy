// define_content_type, upsert_entries and upsert_pages (spec 12.5): the content
// module's own use cases, run as the job. Types and pages are found by their handle,
// so the call is the same whether the thing is new or the AI's own from an earlier
// call: it is made, and when it already exists the use case answers for whose it is
// (a person's type or page is `not_own_draft`). Entries are drafts, marked with the job.
import { AppError } from '../../../../kernel/errors.ts';
import type { ContentService } from '../../../content/index.ts';
import type {
  DefineContentTypeRequest,
  DefineContentTypeResponse,
  UpsertEntriesRequest,
  UpsertEntriesResponse,
  UpsertPagesRequest,
  UpsertPagesResponse,
} from '../../domain/tools.ts';
import type { JobTokenClaims } from '../../domain/usage.ts';
import { aiActorFor } from './ai-actor.ts';
import { inOrder } from './in-order.ts';

export interface ContentToolsDeps {
  readonly content: ContentService;
}

function alreadyThere(error: unknown, code: string): boolean {
  return error instanceof AppError && error.code === code;
}

export function createDefineContentType(deps: ContentToolsDeps): (claims: JobTokenClaims, request: DefineContentTypeRequest) => Promise<DefineContentTypeResponse> {
  const { content } = deps;
  return async (claims, request) => {
    const actor = aiActorFor(claims);
    const { handle, nameAr, nameEn, fields } = request;
    try {
      const made = await content.createType(actor, { handle, nameAr, nameEn, fields });
      return { type: { handle: made.handle, fields: made.fields.length, created: true } };
    } catch (error) {
      if (!alreadyThere(error, 'content.type_exists')) throw error;
    }
    const changed = await content.updateType(actor, handle, { nameAr, nameEn, fields });
    return { type: { handle: changed.handle, fields: changed.fields.length, created: false } };
  };
}

export function createUpsertEntries(deps: ContentToolsDeps): (claims: JobTokenClaims, request: UpsertEntriesRequest) => Promise<UpsertEntriesResponse> {
  const { content } = deps;
  return async (claims, request) => {
    const actor = aiActorFor(claims);
    const done = await inOrder(
      request.entries,
      (entry) =>
        entry.id === undefined
          ? content.createEntry(actor, request.type, { values: entry.values, position: entry.position })
          : content.updateEntry(actor, request.type, entry.id, { values: entry.values, position: entry.position }),
      (entry) => entry.id,
    );
    return { entries: done.map((entry) => ({ id: entry.id, status: 'draft' as const })) };
  };
}

export function createUpsertPages(deps: ContentToolsDeps): (claims: JobTokenClaims, request: UpsertPagesRequest) => Promise<UpsertPagesResponse> {
  const { content } = deps;
  return async (claims, request) => {
    const actor = aiActorFor(claims);
    const done = await inOrder(
      request.pages,
      async (page) => {
        const { handle, ...rest } = page;
        try {
          return await content.createPage(actor, { handle, ...rest });
        } catch (error) {
          if (!alreadyThere(error, 'content.page_exists')) throw error;
        }
        return content.updatePage(actor, handle, rest);
      },
      (page) => page.handle,
    );
    return { pages: done.map((page) => ({ handle: page.handle, status: 'draft' as const })) };
  };
}
