// The content module's use cases, wired to one repository, one clock and the
// mail to the store. The panel routes, the storefront's form door and the other
// modules call these and nothing deeper.
import type { Actor } from '../../../kernel/actor.ts';
import type { FormDescription } from '../domain/form-description.ts';
import { contextOf, type ContentDeps } from './context.ts';
import { dropJobDrafts, type DropReport } from './drop-drafts.ts';
import { reviewJobDrafts, type DraftReport } from './drafts.ts';
import { createPage, getPage, listAiDraftPages, updatePage, type NewPageInput, type PageInput, type PageView } from './pages.ts';
import { createEntry, deleteEntry, getEntry, listEntries, updateEntry, type EntryListQuery, type EntryPage, type EntryView, type NewEntryInput } from './entries.ts';
import { deleteSubmission, listSubmissions, submitForm, type FormRequest, type SubmissionAccepted, type SubmissionPage } from './submissions.ts';
import { createType, deleteType, describeTypeForm, getType, listTypes, updateType, type CreateTypeInput, type TypeInput, type TypeView } from './types.ts';

export interface ContentService {
  listTypes(actor: Actor | undefined): Promise<readonly TypeView[]>;
  getType(actor: Actor | undefined, handle: string): Promise<TypeView>;
  createType(actor: Actor | undefined, input: CreateTypeInput): Promise<TypeView>;
  updateType(actor: Actor | undefined, handle: string, input: TypeInput): Promise<TypeView>;
  deleteType(actor: Actor | undefined, handle: string): Promise<void>;
  /** The edit form of a type, as the panel draws it (CNT-1). */
  describeForm(actor: Actor | undefined, handle: string): Promise<FormDescription>;

  listEntries(actor: Actor | undefined, handle: string, query: EntryListQuery): Promise<EntryPage>;
  getEntry(actor: Actor | undefined, handle: string, id: string): Promise<EntryView>;
  createEntry(actor: Actor | undefined, handle: string, input: NewEntryInput): Promise<EntryView>;
  updateEntry(actor: Actor | undefined, handle: string, id: string, input: NewEntryInput): Promise<EntryView>;
  deleteEntry(actor: Actor | undefined, handle: string, id: string): Promise<void>;

  getPage(actor: Actor | undefined, handle: string): Promise<PageView>;
  createPage(actor: Actor | undefined, input: NewPageInput): Promise<PageView>;
  updatePage(actor: Actor | undefined, handle: string, input: PageInput): Promise<PageView>;
  /** Pages an AI job made that are still drafts (the approval window offers them to the merchant). */
  listAiDraftPages(actor: Actor | undefined, limit: number): Promise<readonly PageView[]>;

  /** What an AI job made, judged as the merchant's own screens would judge it (the studio's data check). */
  reviewJobDrafts(actor: Actor | undefined, jobId: string): Promise<DraftReport>;
  /** Removes the types, entries and pages a job made that no person has touched (a failed job's clean-up). Only the job itself may ask. */
  dropJobDrafts(actor: Actor | undefined, jobId: string): Promise<DropReport>;

  listSubmissions(actor: Actor | undefined, query: { readonly page?: number | undefined; readonly pageSize?: number | undefined }): Promise<SubmissionPage>;
  deleteSubmission(actor: Actor | undefined, id: string): Promise<void>;
}

/** The storefront's door for the forms of spec 9.5: a visitor, no actor. */
export interface FormIntake {
  submit(request: FormRequest): Promise<SubmissionAccepted>;
}

export function createContentService(deps: ContentDeps): ContentService & FormIntake {
  const ctx = contextOf(deps);
  return {
    listTypes: (actor) => listTypes(ctx, actor),
    getType: (actor, handle) => getType(ctx, actor, handle),
    createType: (actor, input) => createType(ctx, actor, input),
    updateType: (actor, handle, input) => updateType(ctx, actor, handle, input),
    deleteType: (actor, handle) => deleteType(ctx, actor, handle),
    describeForm: (actor, handle) => describeTypeForm(ctx, actor, handle),
    listEntries: (actor, handle, query) => listEntries(ctx, actor, handle, query),
    getEntry: (actor, handle, id) => getEntry(ctx, actor, handle, id),
    createEntry: (actor, handle, input) => createEntry(ctx, actor, handle, input),
    updateEntry: (actor, handle, id, input) => updateEntry(ctx, actor, handle, id, input),
    deleteEntry: (actor, handle, id) => deleteEntry(ctx, actor, handle, id),
    getPage: (actor, handle) => getPage(ctx, actor, handle),
    listAiDraftPages: (actor, limit) => listAiDraftPages(ctx, actor, limit),
    createPage: (actor, input) => createPage(ctx, actor, input),
    updatePage: (actor, handle, input) => updatePage(ctx, actor, handle, input),
    reviewJobDrafts: (actor, jobId) => reviewJobDrafts(ctx, actor, jobId),
    dropJobDrafts: (actor, jobId) => dropJobDrafts(ctx, actor, jobId),
    listSubmissions: (actor, query) => listSubmissions(ctx, actor, query),
    deleteSubmission: (actor, id) => deleteSubmission(ctx, actor, id),
    submit: (request) => submitForm(ctx, request),
  };
}
