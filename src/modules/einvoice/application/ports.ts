// What the e-invoicing use cases need of the outside (spec 18.9): a database on one store's transaction, the app that talks to ZATCA, the
// frozen documents of part A, and the apps framework for the install of the app. Postgres is in infra/.
import type { Actor } from '../../../kernel/actor.ts';
import type { CreditNoteView, InvoiceView } from '../../tax/index.ts';
import type { DocumentKind, DocumentToSign, SignedDocument, UnitIdentity } from '../domain/document.ts';
import type { Reported, SubmissionState, ZatcaMessage } from '../domain/submission.ts';
import type { Environment, Failure, Step, Unit, UnitDetails, UnitState } from '../domain/unit.ts';

/** What the store's tax settings say that the unit needs: the seller's identity. */
export interface TaxFacts {
  readonly registered: boolean;
  readonly country: string | null;
  readonly currency: string;
  readonly taxNumber: string;
  readonly sellerNameAr: string;
  readonly sellerNameEn: string;
}

export interface PendingRef {
  readonly kind: 'invoice' | 'credit_note';
  readonly id: string;
  readonly issuedAt: Date;
}

export interface NewSubmission {
  readonly id: string;
  readonly unitId: string;
  readonly icv: bigint;
  readonly pih: string;
  readonly kind: 'invoice' | 'credit_note';
  readonly documentId: string;
  readonly documentNumber: string;
  readonly uuid: string;
  readonly issuedAt: Date;
  readonly signed: SignedDocument;
}

/** A submission taken for sending: the document as it must go, and which environment's ZATCA it goes to. */
export interface Claimed {
  readonly id: string;
  readonly environment: Environment;
  readonly uuid: string;
  readonly hash: string;
  readonly xml: string;
  readonly attempts: number;
}

export interface SubmissionView {
  readonly id: string;
  readonly icv: string;
  readonly kind: 'invoice' | 'credit_note';
  readonly documentId: string;
  readonly number: string;
  readonly issuedAt: Date;
  readonly state: SubmissionState;
  /** Still to be sent more than 24 hours after the document was issued. */
  readonly overdue: boolean;
  readonly attempts: number;
  readonly lastError: string;
  readonly httpStatus: number | null;
  readonly messages: readonly ZatcaMessage[];
  readonly answeredAt: Date | null;
}

export interface StatusView {
  /** `queued`: part A issued it and it has not been given its place in the chain yet. */
  readonly state: SubmissionState | 'queued';
  readonly overdue: boolean;
}

export type Attention = 'attention' | 'all';

export interface StepPatch {
  readonly state?: UnitState;
  readonly complianceRequestId?: string;
  readonly failedStep: Step | null;
  readonly failure: Failure | null;
}

export interface EinvoiceTx {
  taxFacts(): Promise<TaxFacts | undefined>;
  /** The store's unit; `lock` holds its row until the transaction ends (the chain is taken one document at a time). */
  unit(lock: boolean): Promise<Unit | undefined>;
  insertUnit(id: string, details: UnitDetails, at: Date): Promise<void>;
  updateDetails(details: UnitDetails, at: Date): Promise<void>;
  markStep(patch: StepPatch, at: Date): Promise<void>;
  /** The oldest document part A issued that has no place in the chain yet. */
  nextPending(): Promise<PendingRef | undefined>;
  insertSubmission(row: NewSubmission, at: Date): Promise<void>;
  dropPending(kind: 'invoice' | 'credit_note', id: string): Promise<void>;
  moveChain(unitId: string, icv: bigint, hash: string): Promise<void>;
  /** Takes the documents due for sending, the oldest number first, and keeps them for this worker until `until`. */
  claimDue(now: Date, until: Date, limit: number): Promise<readonly Claimed[]>;
  /** Writes ZATCA's answer: final when `state` is not pending, else when to try again. */
  recordAnswer(id: string, update: { readonly state: SubmissionState; readonly reported: Reported; readonly nextAt: Date; readonly at: Date }): Promise<void>;
  submissions(filter: Attention, before: bigint | undefined, limit: number, now: Date): Promise<readonly SubmissionView[]>;
  statusOf(kind: 'invoice' | 'credit_note', ids: readonly string[], now: Date): Promise<ReadonlyMap<string, StatusView>>;
  /** Documents waiting for their place, and signed documents not yet answered. */
  openWork(): Promise<number>;
  counts(now: Date): Promise<{ readonly rejected: number; readonly overdue: number; readonly pending: number }>;
}

export interface EinvoiceRepository {
  inStore<T>(storeId: string, fn: (tx: EinvoiceTx) => Promise<T>): Promise<T>;
  /** The stores with a document waiting for its place, and those with a signed document due for sending: ids only. */
  storesWithWork(kind: 'sign' | 'send', now: Date, limit: number): Promise<readonly string[]>;
}

export interface Issued {
  readonly requestId: string;
}

export type StepResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: Failure; readonly unreachable: boolean };

export interface CsrRequest {
  readonly environment: Environment;
  readonly unitId: string;
  readonly taxNumber: string;
  readonly organization: string;
  readonly identity: UnitIdentity;
}

export interface SamplesRequest {
  readonly environment: Environment;
  readonly now: Date;
  readonly unitId: string;
  readonly seller: { readonly taxNumber: string; readonly nameAr: string; readonly nameEn: string };
  readonly identity: UnitIdentity;
}

/**
 * What a tax invoice app does for a store: it makes the key and the request, asks ZATCA for the certificates, signs documents (pure, no
 * network) and sends them. It is made from the store's own keys for one use and keeps nothing. It never touches the database.
 */
export interface TaxInvoicer {
  /** A new key and the certificate request for it. The base keeps the key sealed. */
  makeCsr(input: CsrRequest): { readonly privateKeyPem: string; readonly csr: string };
  /** Asks for the compliance certificate with the one-time password. Returns the certificate and its secret to keep sealed. */
  complianceCsid(input: { readonly environment: Environment; readonly csr: string; readonly otp: string }): Promise<StepResult<{ readonly requestId: string; readonly token: string; readonly secret: string }>>;
  /** Sends one sample of each document the store will issue through ZATCA's compliance check. */
  checkSamples(input: SamplesRequest): Promise<StepResult<null>>;
  /** Asks for the production certificate, with the compliance certificate it holds. */
  productionCsid(input: { readonly environment: Environment; readonly requestId: string }): Promise<StepResult<{ readonly requestId: string; readonly token: string; readonly secret: string }>>;
  /** A new production certificate for a new request, with the old one as the credential. */
  renew(input: { readonly environment: Environment; readonly csr: string; readonly otp: string }): Promise<StepResult<{ readonly requestId: string; readonly token: string; readonly secret: string }>>;
  /** Makes the signed UBL document of one of part A's documents. Pure. */
  sign(input: { readonly doc: DocumentToSign; readonly signedAt: Date }): SignedDocument;
  /** Sends a signed document and reports what ZATCA said. */
  report(input: { readonly environment: Environment; readonly uuid: string; readonly hash: string; readonly xml: string }): Promise<Reported>;
}

/** The store's tax invoice app, made from its own settings and keys: `setup` while it is being set up, `new` to sign, `settle` to send. */
export interface TaxInvoicers {
  invoicerFor(storeId: string, purpose: 'setup' | 'new' | 'settle'): Promise<TaxInvoicer | undefined>;
}

/** The frozen documents of part A, read for the signing step. */
export interface DocumentsSource {
  read(storeId: string, kind: DocumentKind, id: string): Promise<{ readonly invoice: InvoiceView; readonly note: CreditNoteView | undefined } | undefined>;
}

/** The steps of the apps framework the onboarding takes for the merchant. */
export interface AppsSteps {
  /** Installs the app unless it already is. */
  ensureInstalled(actor: Actor): Promise<void>;
  /** Seals what the app keeps, or removes it (an empty text). */
  keep(actor: Actor, secrets: Readonly<Record<string, string>>): Promise<void>;
  /** Enables the app (the app is asked whether it holds what it needs). */
  enable(actor: Actor): Promise<void>;
}
