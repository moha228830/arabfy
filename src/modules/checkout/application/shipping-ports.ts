// What shipping asks of storage on the checkout side (spec 18.7): the rates a zone offers, where it reaches, the pickup
// locations with their hours, and the slots a shopper may book. Every method runs on ONE store's transaction.
import type { AreaRule, MethodTerms } from '../domain/rates.ts';

export interface PickupHours {
  /** 0 is Sunday. */
  readonly weekday: number;
  /** HH:MM. */
  readonly opens: string;
  readonly closes: string;
}

export interface PickupRecord {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly address: string;
  readonly phone: string;
  readonly active: boolean;
  readonly archived: boolean;
  readonly hours: readonly PickupHours[];
}

export interface SlotRecord {
  readonly id: string;
  readonly kind: 'delivery' | 'pickup';
  readonly locationId: string | null;
  /** YYYY-MM-DD. */
  readonly date: string;
  /** HH:MM. */
  readonly starts: string;
  readonly ends: string;
  readonly capacity: number;
  readonly booked: number;
  readonly active: boolean;
}

/** A method as the merchant manages it: the terms, and whether it is on. */
export interface MethodRecord extends MethodTerms {
  readonly zoneId: string;
  readonly active: boolean;
  readonly position: number;
}

export interface MethodFields {
  readonly zoneId: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly kind: MethodTerms['kind'];
  readonly feeMinor: bigint | null;
  readonly freeThresholdMinor: bigint | null;
  readonly bands: MethodTerms['bands'];
  readonly active: boolean;
  readonly position: number;
}

/** What pricing a delivery reads. */
export interface ShippingReads {
  zoneAreas(): Promise<readonly AreaRule[]>;
  /** The active methods of a zone besides its own default, with their bands, in the merchant's order. */
  methodsOfZone(zoneId: string): Promise<readonly MethodRecord[]>;
  pickupLocation(id: string): Promise<PickupRecord | undefined>;
  /** The active pickup locations with their hours. */
  pickupLocations(): Promise<readonly PickupRecord[]>;
  slot(id: string): Promise<SlotRecord | undefined>;
  /** The active slots from `fromDate` on that still have room; for a location (pickup) or for delivery when it is null. */
  openSlots(kind: SlotRecord['kind'], locationId: string | null, fromDate: string, limit: number): Promise<readonly SlotRecord[]>;
}

/** What an order's transaction does to a slot: takes a place with one conditional update, and gives it back once. */
export interface SlotHold {
  /** False when the slot is full or off: nothing is taken. */
  bookSlot(input: { readonly orderId: string; readonly slotId: string; readonly at: Date }): Promise<boolean>;
  /** Gives back the order's place; false when there was none or it was already given back. */
  releaseSlot(orderId: string, at: Date): Promise<boolean>;
}

export interface SlotFields {
  readonly kind: SlotRecord['kind'];
  readonly locationId: string | null;
  readonly date: string;
  readonly starts: string;
  readonly ends: string;
  readonly capacity: number;
  readonly active: boolean;
}

export interface LocationFields {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly address: string;
  readonly phone: string;
  readonly active: boolean;
  readonly hours: readonly PickupHours[];
}

/** The merchant's side of shipping: methods, areas, pickup locations and slots. */
export interface ShippingMerchantData {
  listMethods(zoneId: string): Promise<readonly MethodRecord[]>;
  insertMethod(id: string, fields: MethodFields, at: Date): Promise<void>;
  updateMethod(id: string, fields: MethodFields, at: Date): Promise<boolean>;
  /** Archives the method: it is no longer offered, and orders keep their copy. */
  archiveMethod(id: string, at: Date): Promise<boolean>;
  listAreas(zoneId: string): Promise<readonly (AreaRule & { readonly id: string })[]>;
  insertArea(id: string, area: AreaRule): Promise<void>;
  deleteArea(id: string): Promise<boolean>;
  listLocations(): Promise<readonly PickupRecord[]>;
  insertLocation(id: string, fields: LocationFields, at: Date): Promise<void>;
  updateLocation(id: string, fields: LocationFields, at: Date): Promise<boolean>;
  archiveLocation(id: string, at: Date): Promise<boolean>;
  listSlots(fromDate: string, limit: number): Promise<readonly SlotRecord[]>;
  insertSlot(id: string, fields: SlotFields, at: Date): Promise<boolean>;
  updateSlot(id: string, patch: { readonly capacity?: number | undefined; readonly active?: boolean | undefined }): Promise<boolean>;
  zoneExists(id: string): Promise<boolean>;
}
