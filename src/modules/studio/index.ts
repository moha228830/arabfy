// The studio's public face for other modules (spec 5.2): the build job and what it reports, the
// merchant's wording for a failure, the attachments shelf and the account's AI balance. The
// workers, the relay and the engine are composed in the root and are not for other modules.
export type { Jobs, CreateJobInput, CreateJobResult, CancelResult, TransitionResult } from './application/jobs/service.ts';
export type { JobRecord, JobEventRecord, EventKind, EventPayload } from './application/jobs/ports.ts';
export { ACTIVE_STATES, TERMINAL_STATES, JOB_LIMITS } from './domain/job.ts';
export type { JobState, JobKind, FailureReason } from './domain/job.ts';
export type { JobScope } from './domain/usage.ts';
export { merchantMessage } from './application/runner/failure.ts';
export { createAttachmentShelf, ATTACHMENTS_MARK, SHELF_LIMITS } from './application/attachments/shelf.ts';
export type { AddResult, AttachmentShelf, MemoryShelf, ShelfFile } from './application/attachments/shelf.ts';
export { checkAttachment, ATTACHMENT_LIMITS } from './application/attachments/rules.ts';
export type { AttachmentMediaType, CheckedAttachment } from './application/attachments/rules.ts';
export { balanceOf, statementPage, STATEMENT_PAGE, microUsdToUsdText } from './application/usage/index.ts';
export type { Balance, StatementPage, StatementRow, UsageStatementSource } from './application/usage/index.ts';
export type { FollowPlanCredit, SetPlatformDailyLimit } from './application/usage/limit-ports.ts';
export type { UploadFile, ExtractResult } from './application/extract/index.ts';
export { BUILD_SUCCESS, buildSuccessRate, shouldFire } from './domain/build-success.ts';
export type { BuildOutcome, BuildSuccessRate } from './domain/build-success.ts';
