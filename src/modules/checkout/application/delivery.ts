// How an order reaches the shopper, priced (spec 18.7): the zone (named, or found from the address), the method of that zone and its
// rate for THIS cart, or a pickup location, and the slot the shopper booked. The hold (inside the order's transaction) and the
// page's preview both ask this one function, so the page shows the fee the order will be made with. Nothing here writes.
import { AppError } from '../../../kernel/errors.ts';
import { isUuid } from '../domain/refs.ts';
import { rateFor, zoneForAddress, type AddressSpot, type CartMeasure, type MethodTerms } from '../domain/rates.ts';
import type { DeliverySnapshot, QuoteRequest } from '../domain/quote.ts';
import type { CheckoutTx, HoldData, ZoneRecord } from './ports.ts';
import type { PickupHours, PickupRecord, ShippingReads, SlotRecord } from './shipping-ports.ts';
import type { ZoneTerms } from '../domain/totals.ts';

/** What the questions of pricing a delivery need of storage: the zones, and the shipping reads. */
export type DeliveryReads = Pick<HoldData, 'zone' | 'activeZoneCount'> & ShippingReads;
export type PreviewDeliveryReads = Pick<CheckoutTx, 'activeZones'> & ShippingReads;

/** The zone's own default method: its own fee and free threshold, so the zones of before give the fee they always gave. */
export function defaultMethodOf(zone: ZoneRecord): MethodTerms {
  return { id: null, nameAr: zone.nameAr, nameEn: zone.nameEn, kind: 'fixed', feeMinor: zone.feeMinor, freeThresholdMinor: zone.freeThresholdMinor, bands: [] };
}

export interface OfferedMethod {
  readonly method: MethodTerms;
  readonly feeMinor: bigint;
  readonly freeThresholdMinor: bigint | null;
}

/** The methods of a zone that serve this cart, the default first, each with the fee it asks. */
export async function offeredMethods(reads: Pick<ShippingReads, 'methodsOfZone'>, zone: ZoneRecord, cart: CartMeasure): Promise<readonly OfferedMethod[]> {
  const all: MethodTerms[] = [defaultMethodOf(zone), ...(await reads.methodsOfZone(zone.id))];
  const offered: OfferedMethod[] = [];
  for (const method of all) {
    const rate = rateFor(method, cart);
    if (rate !== undefined) offered.push({ method, ...rate });
  }
  return offered;
}

/** The zone the shopper named, else the one whose area holds the address; the refusal when neither. */
export async function zoneOf(reads: Pick<DeliveryReads, 'zone' | 'activeZoneCount' | 'zoneAreas'>, input: { readonly zoneId?: string | undefined; readonly address?: AddressSpot | undefined }): Promise<ZoneRecord> {
  // A store with no active zone accepts no order, whatever zone is named (spec 10.1).
  if ((await reads.activeZoneCount()) === 0) throw new AppError('invalid', 'checkout.no_zones');
  const named = input.zoneId !== undefined && input.zoneId !== '' ? input.zoneId : input.address === undefined ? undefined : zoneForAddress(await reads.zoneAreas(), input.address);
  const zone = named !== undefined && isUuid(named) ? await reads.zone(named) : undefined;
  if (zone === undefined || !zone.active) throw new AppError('invalid', 'checkout.zone_unknown');
  return zone;
}

const pad = (n: number): string => String(n).padStart(2, '0');
/** HH:MM from a Postgres time. */
export const hm = (time: string): string => time.slice(0, 5);

/** 0 is Sunday, as the pickup hours count. */
function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** Does the location open for the whole of this window on this day? */
export function opensFor(hours: readonly PickupHours[], date: string, starts: string, ends: string): boolean {
  const day = hours.find((h) => h.weekday === weekdayOf(date));
  return day !== undefined && hm(day.opens) <= hm(starts) && hm(ends) <= hm(day.closes);
}

export const dayOf = (at: Date): string => `${String(at.getUTCFullYear())}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;

function slotSnapshot(slot: SlotRecord): NonNullable<DeliverySnapshot['slot']> {
  return { id: slot.id, date: slot.date, starts: hm(slot.starts), ends: hm(slot.ends) };
}

/** The slot the shopper named, when it is one this order may take; the refusal otherwise. */
async function checkedSlot(reads: Pick<ShippingReads, 'slot'>, slotId: string, kind: SlotRecord['kind'], locationId: string | null, now: Date): Promise<SlotRecord> {
  const slot = isUuid(slotId) ? await reads.slot(slotId) : undefined;
  if (slot === undefined || !slot.active || slot.kind !== kind || slot.locationId !== locationId) throw new AppError('invalid', 'checkout.slot_unknown');
  if (slot.date < dayOf(now)) throw new AppError('conflict', 'checkout.slot_past');
  if (slot.booked >= slot.capacity) throw new AppError('conflict', 'checkout.slot_full');
  return slot;
}

export interface ChosenDelivery {
  readonly zone: ZoneTerms;
  readonly snapshot: DeliverySnapshot;
  /** The slot to take a place of, when one was named. */
  readonly slot: SlotRecord | undefined;
}

const NONE: ZoneTerms = { id: '', nameAr: '', nameEn: '', feeMinor: 0n, freeThresholdMinor: null };

async function chooseDelivery(reads: DeliveryReads, request: QuoteRequest, cart: CartMeasure, now: Date): Promise<ChosenDelivery> {
  if (request.pickup !== undefined) {
    const location = isUuid(request.pickup.locationId) ? await reads.pickupLocation(request.pickup.locationId) : undefined;
    if (location === undefined || !location.active || location.archived) throw new AppError('invalid', 'checkout.pickup_unknown');
    const slot = request.slotId === undefined ? undefined : await checkedSlot(reads, request.slotId, 'pickup', location.id, now);
    // The hours may have changed since the slot was made: the window is checked against the hours the place keeps NOW.
    if (slot !== undefined && !opensFor(location.hours, slot.date, slot.starts, slot.ends)) throw new AppError('conflict', 'checkout.slot_outside_hours');
    if (slot === undefined && (await reads.openSlots('pickup', location.id, dayOf(now), 1)).length > 0) throw new AppError('invalid', 'checkout.slot_required');
    return {
      zone: { ...NONE, nameAr: location.nameAr, nameEn: location.nameEn },
      snapshot: {
        mode: 'pickup',
        methodId: null,
        methodNameAr: location.nameAr,
        methodNameEn: location.nameEn,
        rateKind: 'pickup',
        pickup: { locationId: location.id, nameAr: location.nameAr, nameEn: location.nameEn, address: location.address },
        slot: slot === undefined ? null : slotSnapshot(slot),
      },
      slot,
    };
  }
  const zone = await zoneOf(reads, { zoneId: request.zoneId, address: request.address });
  const offered = await offeredMethods(reads, zone, cart);
  const wanted = request.methodId === undefined || request.methodId === '' ? undefined : request.methodId.toLowerCase();
  const chosen = wanted === undefined ? offered.find((o) => o.method.id === null) : offered.find((o) => o.method.id?.toLowerCase() === wanted);
  if (chosen === undefined) throw new AppError('invalid', wanted === undefined ? 'checkout.method_unavailable' : 'checkout.delivery_method_unknown');
  const slot = request.slotId === undefined ? undefined : await checkedSlot(reads, request.slotId, 'delivery', null, now);
  return {
    zone: { id: zone.id, nameAr: zone.nameAr, nameEn: zone.nameEn, feeMinor: chosen.feeMinor, freeThresholdMinor: chosen.freeThresholdMinor },
    snapshot: {
      mode: 'delivery',
      methodId: chosen.method.id,
      methodNameAr: chosen.method.nameAr,
      methodNameEn: chosen.method.nameEn,
      rateKind: chosen.method.kind,
      pickup: null,
      slot: slot === undefined ? null : slotSnapshot(slot),
    },
    slot,
  };
}

export { chooseDelivery };

/** What a location says of itself to the shopper, for the page. */
export function pickupView(location: PickupRecord): { readonly id: string; readonly nameAr: string; readonly nameEn: string; readonly address: string } {
  return { id: location.id, nameAr: location.nameAr, nameEn: location.nameEn, address: location.address };
}
