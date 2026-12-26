// What the e-invoicing screens show of a unit (spec 18.9): its details and how far onboarding got, never a key or a certificate.
import type { UnitIdentity } from '../domain/document.ts';
import type { Environment, Failure, Step, Unit, UnitState } from '../domain/unit.ts';
import type { TaxFacts } from './ports.ts';

export interface UnitBody extends UnitIdentity {
  readonly id: string;
  readonly environment: Environment;
  readonly state: UnitState;
  readonly failedStep: Step | null;
  readonly failure: Failure | null;
  /** The number of documents signed so far. */
  readonly signed: string;
  readonly updatedAt: Date;
}

export interface UnitView {
  /** Whether the store may have a unit: registered for tax in Saudi Arabia. */
  readonly eligible: boolean;
  /** The seller as the certificate request will name it (from the store's tax settings). */
  readonly seller: { readonly taxNumber: string; readonly nameAr: string; readonly nameEn: string };
  readonly unit: UnitBody | null;
}

export function viewOf(facts: TaxFacts | undefined, unit: Unit | undefined): UnitView {
  const eligible = facts !== undefined && facts.registered && facts.country === 'SA' && facts.currency === 'SAR';
  return {
    eligible,
    seller: { taxNumber: facts?.taxNumber ?? '', nameAr: facts?.sellerNameAr ?? '', nameEn: facts?.sellerNameEn ?? '' },
    unit:
      unit === undefined
        ? null
        : {
            id: unit.id,
            environment: unit.environment,
            state: unit.state,
            unitName: unit.unitName,
            branch: unit.branch,
            industry: unit.industry,
            shortAddress: unit.shortAddress,
            street: unit.street,
            buildingNumber: unit.buildingNumber,
            district: unit.district,
            city: unit.city,
            postalCode: unit.postalCode,
            idScheme: unit.idScheme,
            idNumber: unit.idNumber,
            exemptionCode: unit.exemptionCode,
            failedStep: unit.failedStep,
            failure: unit.failure,
            signed: unit.icv.toString(),
            updatedAt: unit.updatedAt,
          },
  };
}
