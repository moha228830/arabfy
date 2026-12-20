// What an AI job made in content, judged as the merchant's own screens would judge
// it (spec 12.2, the data check): every entry still matches the type it belongs to
// as the type stands now (a type the job changed after filling it can leave an
// entry short of a required field), every reference is well formed, and every page
// has a handle, a title and a template the engine accepts. Read only.
import { type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { toApi, toStored } from '../domain/entry-values.ts';
import { checkPageHandle, checkPageTexts, checkTemplate } from '../domain/pages.ts';
import { guard, type ContentContext } from './context.ts';

export interface DraftProblem {
  /** The module's own refusal code, e.g. `content.value_invalid`. */
  readonly code: string;
  readonly entity: 'content_type' | 'content_entry' | 'content_page';
  readonly id: string;
  /** What the draft is called, so the model and the merchant can find it. */
  readonly label: string;
  /** The field and the reason, when the refusal names them. */
  readonly detail?: string;
}

export interface DraftReport {
  readonly types: number;
  readonly entries: number;
  readonly pages: number;
  readonly problems: readonly DraftProblem[];
}

function judged(run: () => void): { readonly code: string; readonly detail?: string } | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const field = error.details?.['field'];
    const reason = error.details?.['reason'];
    const detail = [field, reason].filter((part): part is string => typeof part === 'string').join(': ');
    return { code: error.code, ...(detail === '' ? {} : { detail }) };
  }
}

export async function reviewJobDrafts(ctx: ContentContext, actor: Actor | undefined, jobId: string): Promise<DraftReport> {
  const who = guard(actor, 'read_content', { ai: true });
  return ctx.repository.inStore(who.storeId, async (tx) => {
    const problems: DraftProblem[] = [];
    const types = await tx.types();
    const byId = new Map(types.map((type) => [type.id, type]));
    const mine = types.filter((type) => type.createdByJob === jobId);

    const entries = await tx.jobEntries(jobId);
    for (const entry of entries) {
      const type = byId.get(entry.typeId);
      if (type === undefined) continue;
      // The stored values read back as a person would send them, and are judged against the type as it is now.
      const found = judged(() => {
        toStored(type.fields, toApi(type.fields, entry.values));
      });
      if (found !== undefined) problems.push({ ...found, entity: 'content_entry', id: entry.id, label: type.handle });
    }

    const pages = await tx.jobPages(jobId);
    for (const page of pages) {
      const found = judged(() => {
        checkPageHandle(page.handle);
        checkPageTexts(page);
        checkTemplate(page.template);
      });
      if (found !== undefined) problems.push({ ...found, entity: 'content_page', id: page.id, label: page.handle });
    }
    return { types: mine.length, entries: entries.length, pages: pages.length, problems };
  });
}
