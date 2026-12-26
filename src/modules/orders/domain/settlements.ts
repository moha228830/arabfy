// What a carrier owes the merchant for the cash it collected on delivery, and what the merchant recorded it paid (spec 18.7.1).
// The merchant records a payment by hand: a carrier's own interface for it is not documented (Bosta, Aramex) or not read (OTO).

export const MAX_SETTLEMENT_PARCELS = 200;

/** A delivered parcel whose cash the carrier collected and has not yet paid the merchant. */
export interface OwedParcel {
  readonly shipmentId: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly waybill: string;
  /** What the parcel collected on delivery, in minor units. */
  readonly collectedMinor: string;
}

export interface CarrierOwed {
  readonly carrierApp: string;
  readonly currency: string;
  /** The sum of the parcels not yet settled, in minor units. */
  readonly owedMinor: string;
  readonly parcels: readonly OwedParcel[];
}

export interface SettlementView {
  readonly id: string;
  readonly carrierApp: string;
  readonly amountMinor: string;
  readonly currency: string;
  /** YYYY-MM-DD. */
  readonly settledOn: string;
  readonly reference: string;
  readonly parcelCount: number;
  readonly createdAt: Date;
}

export interface CarrierSettlements {
  readonly carriers: readonly CarrierOwed[];
  readonly settlements: readonly SettlementView[];
}

export interface SettlementInput {
  readonly carrierApp: string;
  /** Whole minor units as text. */
  readonly amountMinor: string;
  readonly settledOn: string;
  readonly reference?: string | undefined;
  readonly shipmentIds: readonly string[];
}

/** A delivered, cash-collected parcel of a carrier that no settlement holds yet: what the database lists before the amounts are worked out. */
export interface SettlementCandidate {
  readonly shipmentId: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly waybill: string;
  readonly carrierApp: string;
  readonly currency: string;
}
