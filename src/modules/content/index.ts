// The content module's public surface (spec 5.2): its use cases and the shapes
// they take and return. Postgres and the mail log live in infra/ and are built
// in the composition root.
export { createContentService } from './application/service.ts';
export type { ContentService, FormIntake } from './application/service.ts';
export type { ContentDeps, FormRateLimits } from './application/context.ts';
export type { FormMail, FormMailer, StoreDirectory, ContentRepository, EntryStatus, PageStatus } from './application/ports.ts';
export type { CreateTypeInput, TypeInput, TypeView } from './application/types.ts';
export type { EntryView, EntryPage, NewEntryInput } from './application/entries.ts';
export type { PageInput, NewPageInput, PageView } from './application/pages.ts';
export type { DraftProblem, DraftReport } from './application/drafts.ts';
export type { DropReport } from './application/drop-drafts.ts';
export type { FormRequest, SubmissionAccepted } from './application/submissions.ts';

export { FIELD_TYPES, ITEM_TYPES, LIMITS as CONTENT_LIMITS } from './domain/field-defs.ts';
export type { FieldDef, FieldType, ItemType } from './domain/field-defs.ts';
export type { FormDescription, FormField } from './domain/form-description.ts';
export { FORM_KINDS, FORM_LIMITS, HONEYPOT_FIELD } from './domain/forms.ts';
export type { FormKind, Submission } from './domain/forms.ts';
