// What the shipment use cases need from storage (spec 18.7), inside the one transaction of the order's store.
import type { ShipmentAction, ShipmentStatus } from '../domain/shipments.ts';
import type { TrackingFact } from '../domain/carrier.ts';
import type { ShipmentView, Who } from '../domain/types.ts';

/** One move of a shipment, written as its table says it ends (the database checks it again). */
export interface ShipmentMove {
  readonly shipmentId: string;
  readonly who: Who;
  readonly action: ShipmentAction;
  readonly reason: string;
  readonly status: ShipmentStatus;
  readonly attempts: number;
  readonly cash: boolean;
  /** Written with a ship or a retry; null leaves the courier as it was. */
  readonly courier: { readonly name: string; readonly trackingNumber: string } | null;
}

export interface CarrierFacts {
  readonly carrierApp: string;
  readonly waybill: string;
  readonly labelUrl: string;
  readonly trackingNumber: string;
  readonly courierName: string;
}

export interface CarrierEventRow {
  readonly carrierApp: string;
  readonly eventId: string;
  readonly shipmentId: string | null;
  readonly fact: TrackingFact;
  readonly outcome: 'applied' | 'ignored' | 'refused';
  readonly detail: string;
}

export interface ShipmentStore {
  /** The shipments of the order with their lines, the rows locked until this transaction ends. */
  shipmentsOf(orderId: string): Promise<readonly ShipmentView[]>;
  moveShipment(move: ShipmentMove): Promise<void>;
  /** A new draft shipment holding these lines (the number is the next one of the order). */
  insertShipment(input: { readonly id: string; readonly orderId: string; readonly lines: readonly { readonly orderLineId: string; readonly quantity: number }[] }): Promise<void>;
  /** Says that a returned parcel's lines wait in this new draft: they count there, not on the returned parcel. */
  setRedraft(shipmentId: string, redraftId: string): Promise<void>;
  /** Sets how much of a line a draft shipment holds; zero takes the line out of it. */
  setShipmentLine(shipmentId: string, orderLineId: string, quantity: number): Promise<void>;
  /** The carrier's waybill and label, saved on the shipment (the only fields a carrier's call writes). */
  saveCarrier(shipmentId: string, facts: CarrierFacts): Promise<void>;
  /** The shipment of this store that holds this waybill of this carrier, or undefined. */
  shipmentByWaybill(carrierApp: string, waybill: string): Promise<{ readonly orderId: string; readonly shipmentId: string } | undefined>;
  /** How many parcels of the store are with this carrier and not finished (unfulfilled and preparing ones with a waybill count: removing the app would strand them). */
  openCarrierParcels(carrierApp: string): Promise<number>;
  /** What became of a carrier's notification that was taken before, or undefined when it is new. */
  carrierEvent(carrierApp: string, eventId: string): Promise<'applied' | 'ignored' | 'refused' | undefined>;
  recordCarrierEvent(row: CarrierEventRow): Promise<void>;
  /** Claims a parcel for the tracking sweep: true for the one worker that finds it not asked about within `everyMs`, false for every other at once. */
  claimCarrierPoll(shipmentId: string, everyMs: number): Promise<boolean>;
  /** Runs `fn` so that what it wrote is undone when it throws, and the transaction goes on (a savepoint). */
  attempt<T>(fn: () => Promise<T>): Promise<T>;
}
