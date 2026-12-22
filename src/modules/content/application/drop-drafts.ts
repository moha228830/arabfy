// What a failed build job leaves behind in content, taken away (spec 12.2): the types, entries and pages it made,
// but only those no person has touched. A draft somebody edited or published stays, an entry another kept entry
// refers to stays, and a type stays while anything of anyone else's is in it or a theme version reads it. When the
// facts say anything else, the draft stays.
import { AppError } from '../../../kernel/errors.ts';
import type { Actor } from '../../../kernel/actor.ts';
import { versionsUsingType } from '../domain/theme-usage.ts';
import { guard, inStoreAs, type ContentContext } from './context.ts';
import type { DraftEntryFacts, DraftPageFacts } from './ports.ts';

export interface DropReport {
  readonly removed: { readonly types: number; readonly entries: number; readonly pages: number };
  readonly kept: { readonly types: number; readonly entries: number; readonly pages: number };
}

export const entryIsUntouched = (e: DraftEntryFacts): boolean => e.status === 'draft' && !e.touchedByPerson && !e.referenced;
export const pageIsUntouched = (p: DraftPageFacts): boolean => p.status === 'draft' && !p.touchedByPerson;

/**
 * Removes the types, entries and pages `jobId` made that no person has touched. Only the job itself may ask (an
 * `ai_job` actor whose id is the job): a person's actor, or another job's, is refused. The store is the actor's,
 * so one store's clean-up never reaches another's rows.
 */
export async function dropJobDrafts(ctx: ContentContext, actor: Actor | undefined, jobId: string): Promise<DropReport> {
  const who = guard(actor, 'write_content', { ai: true });
  if (who.kind !== 'ai_job' || who.id !== jobId) throw new AppError('forbidden', 'actor.not_own_draft');
  return inStoreAs(ctx, who, async (tx) => {
    const facts = await tx.jobDraftFacts(jobId);
    const dropEntries = facts.entries.filter(entryIsUntouched).map((e) => e.id);
    const dropPages = facts.pages.filter(pageIsUntouched).map((p) => p.id);
    const gone = new Set(dropEntries);
    const sources = facts.types.length === 0 ? [] : await tx.themeSources();
    const dropTypes = facts.types
      .filter((t) => !t.touchedByPerson && t.entryIds.every((id) => gone.has(id)) && versionsUsingType(sources, t.handle).length === 0)
      .map((t) => t.id);
    await tx.deleteEntries(dropEntries);
    await tx.deletePages(dropPages);
    for (const id of dropTypes) await tx.deleteType(id);
    return {
      removed: { types: dropTypes.length, entries: dropEntries.length, pages: dropPages.length },
      kept: { types: facts.types.length - dropTypes.length, entries: facts.entries.length - dropEntries.length, pages: facts.pages.length - dropPages.length },
    };
  });
}
