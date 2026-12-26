// What the carrier settlements need from storage (spec 18.7.1), inside the one transaction of the store.
import type { SettlementCandidate, SettlementView } from '../domain/settlements.ts';

export interface NewSettlement {
  readonly id: string;
  readonly carrierApp: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly settledOn: string;
  readonly reference: string;
  readonly recordedBy: string;
  readonly parcels: readonly { readonly shipmentId: string; readonly collectedMinor: bigint }[];
}

export interface SettlementStore {
  /** The delivered parcels with cash collected by a carrier and held by no settlement; one carrier's when named. */
  settlementCandidates(carrierApp: string | undefined): Promise<readonly SettlementCandidate[]>;
  /** The settlements recorded, newest first. */
  settlementsRecorded(): Promise<readonly SettlementView[]>;
  /** Writes the settlement and its parcels; the database refuses more than was collected and a parcel settled twice. */
  insertSettlement(settlement: NewSettlement): Promise<void>;
}
