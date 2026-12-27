// The e-invoicing calls of the panel (spec 18.9): the store's ZATCA unit and its onboarding steps, the state of each document, and the
// store-wide view of what was rejected or is overdue. The server never sends a key or a certificate, so nothing here can show one.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

export const ENVIRONMENTS = ['sandbox', 'simulation', 'production'] as const;
export const EXEMPTION_CODES = ['VATEX-SA-29', 'VATEX-SA-29-7', 'VATEX-SA-30'] as const;
export const ID_SCHEMES = ['CRN', 'MOM', 'MLS', '700', 'SAG', 'OTH'] as const;

const Message = z.object({ type: z.enum(['info', 'warning', 'error']), code: z.string(), message: z.string() });
export type ZatcaMessage = z.infer<typeof Message>;
const Failure = z.object({ code: z.string(), messages: z.array(Message) });

const Identity = {
  unitName: z.string(),
  branch: z.string(),
  industry: z.string(),
  shortAddress: z.string(),
  street: z.string(),
  buildingNumber: z.string(),
  district: z.string(),
  city: z.string(),
  postalCode: z.string(),
  idScheme: z.enum(ID_SCHEMES),
  idNumber: z.string(),
  exemptionCode: z.enum(EXEMPTION_CODES),
};

export const UnitState = z.enum(['draft', 'csid_issued', 'checked', 'active']);
export type UnitState = z.infer<typeof UnitState>;
export const UnitBody = z.object({
  id: z.string(),
  environment: z.enum(ENVIRONMENTS),
  state: UnitState,
  ...Identity,
  failedStep: z.enum(['csid', 'checks', 'activate', 'renew']).nullable(),
  failure: Failure.nullable(),
  signed: z.string(),
  updatedAt: z.string(),
});
export type UnitBody = z.infer<typeof UnitBody>;
export const UnitView = z.object({ eligible: z.boolean(), seller: z.object({ taxNumber: z.string(), nameAr: z.string(), nameEn: z.string() }), unit: UnitBody.nullable() });
export type UnitView = z.infer<typeof UnitView>;
export type UnitDetails = Pick<UnitBody, 'environment' | keyof typeof Identity>;

export const DocumentState = z.enum(['queued', 'pending', 'reported', 'warnings', 'rejected']);
export type DocumentState = z.infer<typeof DocumentState>;
const Status = z.object({ state: DocumentState, overdue: z.boolean() });
export type Status = z.infer<typeof Status>;
export const Submission = z.object({
  id: z.string(),
  icv: z.string(),
  kind: z.enum(['invoice', 'credit_note']),
  documentId: z.string(),
  number: z.string(),
  issuedAt: z.string(),
  state: z.enum(['pending', 'reported', 'warnings', 'rejected']),
  overdue: z.boolean(),
  attempts: z.number(),
  lastError: z.string(),
  httpStatus: z.number().nullable(),
  messages: z.array(Message),
  answeredAt: z.string().nullable(),
});
export type Submission = z.infer<typeof Submission>;
const Page = z.object({ items: z.array(Submission), nextCursor: z.string().nullable() });
export type SubmissionsPage = z.infer<typeof Page>;
const Attention = z.object({ rejected: z.number(), overdue: z.number(), pending: z.number() });
export type AttentionCounts = z.infer<typeof Attention>;

export interface EinvoiceApi {
  unit(storeId: string): Promise<UnitView>;
  saveDetails(storeId: string, body: UnitDetails): Promise<UnitView>;
  requestCsid(storeId: string, otp: string): Promise<UnitView>;
  runChecks(storeId: string): Promise<UnitView>;
  activate(storeId: string): Promise<UnitView>;
  renew(storeId: string, otp: string): Promise<UnitView>;
  submissions(storeId: string, filter: 'attention' | 'all', cursor?: string): Promise<SubmissionsPage>;
  statuses(storeId: string, kind: 'invoice' | 'credit_note', ids: readonly string[]): Promise<Readonly<Record<string, Status>>>;
  attention(storeId: string): Promise<AttentionCounts>;
}

const base = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}/einvoice`;

export function createEinvoiceApi(http: Http): EinvoiceApi {
  return {
    unit: (storeId) => http.json('GET', `${base(storeId)}/unit`, { schema: UnitView }),
    saveDetails: (storeId, body) => http.json('PUT', `${base(storeId)}/unit`, { body, schema: UnitView }),
    requestCsid: (storeId, otp) => http.json('POST', `${base(storeId)}/unit/csid`, { body: { otp }, schema: UnitView }),
    runChecks: (storeId) => http.json('POST', `${base(storeId)}/unit/checks`, { schema: UnitView }),
    activate: (storeId) => http.json('POST', `${base(storeId)}/unit/activate`, { schema: UnitView }),
    renew: (storeId, otp) => http.json('POST', `${base(storeId)}/unit/renew`, { body: { otp }, schema: UnitView }),
    submissions: (storeId, filter, cursor) => http.json('GET', `${base(storeId)}/submissions?filter=${filter}${cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`}`, { schema: Page }),
    statuses: (storeId, kind, ids) => http.json('GET', `${base(storeId)}/status?kind=${kind}&ids=${ids.map(encodeURIComponent).join(',')}`, { schema: z.record(z.string(), Status) }),
    attention: (storeId) => http.json('GET', `${base(storeId)}/attention`, { schema: Attention }),
  };
}
