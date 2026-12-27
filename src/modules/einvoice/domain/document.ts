// What the base hands the app to make a signed document of (spec 18.9): part A's frozen figures, the unit's seller details, and the two
// values the chain gives each document (its counter and the hash of the one before). The app only formats and signs; every number is part A's.
import type { CreditNoteView, InvoiceView } from '../../tax/index.ts';

export const DOCUMENT_KINDS = ['invoice', 'credit_note', 'debit_note'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/** The reasons ZATCA lists for an exempt line that need no buyer identity (education and health ask for the buyer's national id, which a retail sale does not have). */
export const EXEMPTION_CODES = ['VATEX-SA-29', 'VATEX-SA-29-7', 'VATEX-SA-30'] as const;
export type ExemptionCode = (typeof EXEMPTION_CODES)[number];

/** The seller's identity and address as ZATCA's XML wants them (part A holds the name, the tax number and one free-text address). */
export interface UnitIdentity {
  readonly unitName: string;
  readonly branch: string;
  readonly industry: string;
  /** The national short address, four letters and four digits, which the certificate request carries. */
  readonly shortAddress: string;
  readonly street: string;
  readonly buildingNumber: string;
  readonly district: string;
  readonly city: string;
  readonly postalCode: string;
  /** The seller's identification scheme (`CRN` is the commercial registration) and its number. */
  readonly idScheme: 'CRN' | 'MOM' | 'MLS' | '700' | 'SAG' | 'OTH';
  readonly idNumber: string;
  readonly exemptionCode: ExemptionCode;
}

export interface DocumentToSign {
  readonly kind: DocumentKind;
  /** The document's own number: `INV-000001`, `CN-000001`. */
  readonly number: string;
  /** Its own identifier on ZATCA's side; a resubmission would be a new one. */
  readonly uuid: string;
  readonly issuedAt: Date;
  /** The counter (ICV) and the hash of the document before it (PIH), both from the chain. */
  readonly icv: bigint;
  readonly pih: string;
  readonly unit: UnitIdentity;
  /** The invoice itself, or the invoice a note corrects. */
  readonly invoice: InvoiceView;
  /** The note, for a credit note (and a debit note, which only the compliance samples make). */
  readonly note?: CreditNoteView | undefined;
}

/** What the app made of a document: the XML to keep and to send, and what the chain needs of it. */
export interface SignedDocument {
  readonly xml: string;
  /** The hash of the document (base64 of SHA-256 of its canonical form): the next document's PIH. */
  readonly hash: string;
  readonly uuid: string;
  /** The phase-2 QR, tags 1 to 9, as base64. */
  readonly qr: string;
}
