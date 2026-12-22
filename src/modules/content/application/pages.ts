// Pages (spec 9.4): add one, change one, read one. A person chooses the status;
// an AI job's pages are drafts, and it changes only the drafts it made (spec 12.5).
import { markerOf, refuseAi, requireOwnDraft, type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { checkPageHandle, checkPageTexts, checkTemplate } from '../domain/pages.ts';
import { checkStatus } from './entries.ts';
import { guard, type ContentContext } from './context.ts';
import type { ContentTransaction, PageRecord, PageStatus } from './ports.ts';

export interface PageView {
  readonly id: string;
  readonly handle: string;
  readonly status: PageStatus;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly bodyAr: string;
  readonly bodyEn: string;
  readonly template: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdByJob?: string | undefined;
}

export interface PageInput {
  readonly titleAr?: string | undefined;
  readonly titleEn?: string | undefined;
  readonly bodyAr?: string | undefined;
  readonly bodyEn?: string | undefined;
  readonly template?: string | undefined;
  readonly status?: string | undefined;
}

export interface NewPageInput extends PageInput {
  readonly handle: string;
}

function viewOf(page: PageRecord): PageView {
  return { ...page };
}

async function thePage(tx: ContentTransaction, handle: string): Promise<PageRecord> {
  const page = await tx.page(handle);
  if (page === undefined) throw new AppError('not_found', 'content.page_not_found');
  return page;
}

/** What the AI asks for in a status is not what it gets: its pages are drafts. */
function statusFor(actor: Actor, asked: string | undefined, fallback: PageStatus): PageStatus {
  const status = checkStatus(asked, fallback);
  if (actor.kind === 'ai_job' && status !== 'draft') refuseAi(actor);
  return status;
}

export async function getPage(ctx: ContentContext, actor: Actor | undefined, handle: string): Promise<PageView> {
  const who = guard(actor, 'read_content');
  return ctx.repository.inStore(who.storeId, async (tx) => viewOf(await thePage(tx, handle)));
}

export async function createPage(ctx: ContentContext, actor: Actor | undefined, input: NewPageInput): Promise<PageView> {
  const who = guard(actor, 'write_content', { ai: true });
  const handle = checkPageHandle(input.handle);
  const texts = { titleAr: input.titleAr ?? '', titleEn: input.titleEn ?? '', bodyAr: input.bodyAr ?? '', bodyEn: input.bodyEn ?? '' };
  checkPageTexts(texts);
  const template = checkTemplate(input.template ?? 'page');
  const status = statusFor(who, input.status, 'draft');
  return ctx.repository.inStore(who.storeId, async (tx) => {
    if ((await tx.page(handle)) !== undefined) throw new AppError('conflict', 'content.page_exists');
    const page = { id: ctx.newId(), handle, status, ...texts, template, createdByJob: markerOf(who) };
    const at = ctx.clock.now();
    await tx.insertPage({ ...page, at });
    return viewOf({ ...page, createdAt: at, updatedAt: at });
  });
}

/** The pages the AI made and nobody has approved yet, for the approval window. */
export async function listAiDraftPages(ctx: ContentContext, actor: Actor | undefined, limit: number): Promise<readonly PageView[]> {
  const who = guard(actor, 'read_content');
  return ctx.repository.inStore(who.storeId, async (tx) => (await tx.aiDraftPages(limit)).map(viewOf));
}

export async function updatePage(ctx: ContentContext, actor: Actor | undefined, handle: string, input: PageInput): Promise<PageView> {
  const who = guard(actor, 'write_content', { ai: true });
  return ctx.repository.inStore(who.storeId, async (tx) => {
    const current = await thePage(tx, handle);
    requireOwnDraft(who, current);
    const next = {
      titleAr: input.titleAr ?? current.titleAr,
      titleEn: input.titleEn ?? current.titleEn,
      bodyAr: input.bodyAr ?? current.bodyAr,
      bodyEn: input.bodyEn ?? current.bodyEn,
    };
    checkPageTexts(next);
    const change = { ...next, template: checkTemplate(input.template ?? current.template), status: statusFor(who, input.status, current.status), at: ctx.clock.now() };
    await tx.updatePage(current.id, change);
    return viewOf({ ...current, ...change, updatedAt: change.at });
  });
}
