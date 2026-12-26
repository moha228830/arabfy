// What a carrier is to the platform (spec 18.7): a way to make a waybill for a parcel, to cancel it, to ask where it stands and to
// read the carrier's own notification. A carrier never sees the database and never decides a parcel's state: it REPORTS a fact
// (picked up, delivered, failed, cash collected) and the base checks the fact against the parcel's table and decides. One contract test
// (test/shipping/carrier-contract.test.ts) runs against each carrier: the fake of this module, and every carrier app from part B on.

export const TRACKING_FACTS = ['picked_up', 'out_for_delivery', 'delivered', 'failed', 'returned', 'cash_collected'] as const;
export type TrackingFact = (typeof TRACKING_FACTS)[number];

/** What the carrier is asked to carry. The reference is unique per parcel: asking twice with it makes one waybill. */
export interface CarrierParcel {
  readonly storeId: string;
  readonly reference: string;
  readonly orderNumber: number;
  readonly recipient: { readonly name: string; readonly phone: string; readonly city: string; readonly line1: string; readonly line2: string; readonly notes: string };
  readonly items: readonly { readonly title: string; readonly quantity: number }[];
  /** The cash the courier collects on delivery; zero when the order is already paid. */
  readonly cashMinor: bigint;
  readonly currency: string;
  readonly weightGrams: number;
}

export interface CarrierWaybill {
  readonly waybill: string;
  readonly trackingNumber: string;
  readonly courierName: string;
  /** Where the label is: the address of the PDF the carrier holds, or of its page. Empty when the carrier hands the label over as a file (`Carrier.label`). */
  readonly labelUrl: string;
}

export type CancelResult = { readonly kind: 'cancelled' } | { readonly kind: 'refused'; readonly reason: string };

/** A notification from the carrier's server, after the carrier's signature was checked. */
export interface TrackingEvent {
  readonly eventId: string;
  readonly waybill: string;
  readonly fact: TrackingFact;
  readonly occurredAt?: Date | undefined;
}

export interface TrackingNotification {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>> | undefined;
}

export interface Carrier {
  /** Makes the waybill. Asking again with the same reference answers the same waybill. */
  createShipment(parcel: CarrierParcel): Promise<CarrierWaybill>;
  /** Cancels a waybill that has not been picked up. Cancelling again is the same answer. */
  cancel(storeId: string, waybill: string): Promise<CancelResult>;
  /** Where the parcel stands: every fact the carrier has about it, oldest first (a missed notification is found this way). */
  status(storeId: string, waybill: string): Promise<readonly TrackingFact[]>;
  /** Reads a notification: checks its signature and says what happened. Undefined for one it does not understand; a bad signature throws. */
  parseTracking(notification: TrackingNotification): Promise<TrackingEvent | undefined>;
  /**
   * For a carrier that makes the waybill's tracking number or label after it answered (an asynchronous one answers a PENDING waybill
   * first: the waybill with no tracking number): asks again for them. Undefined when the carrier does not know the waybill.
   */
  waybillOf?(storeId: string, waybill: string): Promise<CarrierWaybill | undefined>;
  /** For a carrier whose label is a file it hands over, not an address it holds: the label's bytes. Undefined when there is none. */
  label?(storeId: string, waybill: string): Promise<CarrierLabel | undefined>;
}

/** A label a carrier hands over as a file. */
export interface CarrierLabel {
  readonly contentType: 'application/pdf';
  readonly bytes: Uint8Array;
}

/** What each fact asks of a parcel, in order: the moves of the parcel's table that make it true. */
export const FACT_STEPS: Readonly<Record<TrackingFact, readonly ('ship' | 'deliver' | 'fail' | 'back' | 'collect_cash')[]>> = {
  picked_up: ['ship'],
  out_for_delivery: ['ship'],
  delivered: ['ship', 'deliver'],
  failed: ['ship', 'fail'],
  returned: ['back'],
  cash_collected: ['ship', 'deliver', 'collect_cash'],
};
