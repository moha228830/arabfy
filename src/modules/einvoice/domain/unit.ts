// The e-invoicing unit of a store (spec 18.9): one per store to start. Its life: details saved (`draft`), the compliance certificate issued
// (`csid_issued`), the sample documents passed (`checked`), the production certificate issued (`active`). The moves are listed here only.
import { AppError } from '../../../kernel/errors.ts';
import { EXEMPTION_CODES, type ExemptionCode, type UnitIdentity } from './document.ts';

export const ENVIRONMENTS = ['sandbox', 'simulation', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export const UNIT_STATES = ['draft', 'csid_issued', 'checked', 'active'] as const;
export type UnitState = (typeof UNIT_STATES)[number];

export const STEPS = ['csid', 'checks', 'activate', 'renew'] as const;
export type Step = (typeof STEPS)[number];

/** The state a step starts from, and the state it leads to. A renewal is for a unit that is already active. */
export const MOVES: Readonly<Record<Step, { readonly from: readonly UnitState[]; readonly to: UnitState }>> = {
  csid: { from: ['draft', 'csid_issued', 'checked'], to: 'csid_issued' },
  checks: { from: ['csid_issued', 'checked'], to: 'checked' },
  activate: { from: ['checked'], to: 'active' },
  renew: { from: ['active'], to: 'active' },
};

export interface Failure {
  readonly code: string;
  readonly messages: readonly { readonly type: 'info' | 'warning' | 'error'; readonly code: string; readonly message: string }[];
}

export interface Unit extends UnitIdentity {
  readonly id: string;
  readonly environment: Environment;
  readonly state: UnitState;
  readonly complianceRequestId: string;
  readonly failedStep: Step | null;
  readonly failure: Failure | null;
  readonly icv: bigint;
  readonly pih: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface UnitDetails extends UnitIdentity {
  readonly environment: Environment;
}

const SCHEMES: readonly string[] = ['CRN', 'MOM', 'MLS', '700', 'SAG', 'OTH'];

function bad(field: string): never {
  throw new AppError('invalid', 'einvoice.details_invalid', { details: { field } });
}

const text = (field: string, value: string, max: number): string => {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > max) bad(field);
  return trimmed;
};

/** The details a merchant gave, checked the way the database checks them, so a refusal names the field. */
export function checkDetails(input: UnitDetails): UnitDetails {
  if (!ENVIRONMENTS.includes(input.environment)) bad('environment');
  if (!/^[0-9]{4}$/u.test(input.buildingNumber)) bad('buildingNumber');
  if (!/^[0-9]{5}$/u.test(input.postalCode)) bad('postalCode');
  if (!/^[A-Za-z0-9 ]{4,20}$/u.test(input.shortAddress.trim())) bad('shortAddress');
  if (!/^[A-Za-z0-9]{1,30}$/u.test(input.idNumber.trim())) bad('idNumber');
  if (!SCHEMES.includes(input.idScheme)) bad('idScheme');
  if (!EXEMPTION_CODES.some((c: ExemptionCode) => c === input.exemptionCode)) bad('exemptionCode');
  return {
    environment: input.environment,
    unitName: text('unitName', input.unitName, 100),
    branch: text('branch', input.branch, 100),
    industry: text('industry', input.industry, 100),
    shortAddress: input.shortAddress.trim(),
    street: text('street', input.street, 150),
    buildingNumber: input.buildingNumber,
    district: text('district', input.district, 100),
    city: text('city', input.city, 100),
    postalCode: input.postalCode,
    idScheme: input.idScheme,
    idNumber: input.idNumber.trim(),
    exemptionCode: input.exemptionCode,
  };
}

/** The OTP the Fatoora portal gives: six digits. It is checked here and never kept. */
export function checkOtp(otp: string): string {
  if (!/^[0-9]{6}$/u.test(otp)) throw new AppError('invalid', 'einvoice.otp_invalid');
  return otp;
}
