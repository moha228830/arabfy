// The e-invoicing module's public surface (spec 18.9): what the base hands an app to sign and what the app hands back, the unit's life, the
// signing and sending use cases the workers run, and the ports the composition fills.
export { createEinvoiceService } from './application/service.ts';
export type { EinvoiceService, SubmissionsPage } from './application/service.ts';
export type { EinvoiceDeps } from './application/context.ts';
export type { UnitBody, UnitView } from './application/views.ts';
export type {
  AppsSteps,
  Attention,
  CsrRequest,
  DocumentsSource,
  EinvoiceRepository,
  EinvoiceTx,
  NewSubmission,
  PendingRef,
  SamplesRequest,
  StatusView,
  StepPatch,
  StepResult,
  SubmissionView,
  TaxFacts,
  TaxInvoicer,
  TaxInvoicers,
} from './application/ports.ts';
export { DOCUMENT_KINDS, EXEMPTION_CODES } from './domain/document.ts';
export type { DocumentKind, DocumentToSign, ExemptionCode, SignedDocument, UnitIdentity } from './domain/document.ts';
export { ENVIRONMENTS, MOVES, STEPS, UNIT_STATES, checkDetails, checkOtp } from './domain/unit.ts';
export type { Environment, Failure, Step, Unit, UnitDetails, UnitState } from './domain/unit.ts';
export { CLAIM_MS, REPORT_WITHIN_MS, SUBMISSION_STATES, backoffMs, isOverdue, stateAfter } from './domain/submission.ts';
export type { ReportKind, Reported, SubmissionState, ZatcaMessage } from './domain/submission.ts';
