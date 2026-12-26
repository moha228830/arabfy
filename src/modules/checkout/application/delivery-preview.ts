// What the checkout page offers for getting the goods (spec 18.7), and the delivery the totals are for. The page is forgiving where the
// order is not: a method that does not serve the cart, a slot that is full or of the other kind is simply not the pick, and the
// page shows what is chosen. The order, priced again inside its transaction (hold.ts), refuses what the page never offered.
import type { CartMeasure } from '../domain/rates.ts';
import type { ZoneTerms } from '../domain/totals.ts';
import { isUuid } from '../domain/refs.ts';
import type { ZoneRecord } from './ports.ts';
import type { PickupRecord, SlotRecord } from './shipping-ports.ts';
import { dayOf, offeredMethods, opensFor, type OfferedMethod, type PreviewDeliveryReads } from './delivery.ts';

/** What the shopper typed or pressed about delivery: any of it may be missing or stale. */
export interface DeliveryChoice {
  readonly zoneId?: string | undefined;
  /** The method of the zone; '' or none is the zone's own default. */
  readonly methodId?: string | undefined;
  /** A pickup location: the order is collected there and the zone is not in play. */
  readonly pickupId?: string | undefined;
  readonly slotId?: string | undefined;
}

export interface PreviewDelivery {
  readonly zones: readonly ZoneRecord[];
  readonly zone: ZoneRecord | undefined;
  /** The methods of the zone that serve this cart, the zone's own first. */
  readonly methods: readonly OfferedMethod[];
  readonly method: OfferedMethod | undefined;
  readonly pickups: readonly PickupRecord[];
  readonly pickup: PickupRecord | undefined;
  /** The open windows of what is chosen (delivery, or the pickup location). */
  readonly slots: readonly SlotRecord[];
  readonly slot: SlotRecord | undefined;
  /** What the totals are computed with; undefined when there is nowhere to deliver and nothing to collect. */
  readonly terms: ZoneTerms | undefined;
}

const WINDOWS = 30;
const NONE: ZoneTerms = { id: '', nameAr: '', nameEn: '', feeMinor: 0n, freeThresholdMinor: null };


export async function previewDelivery(reads: PreviewDeliveryReads, choice: DeliveryChoice, cart: CartMeasure, now: Date): Promise<PreviewDelivery> {
  const zones = await reads.activeZones();
  const pickups = await reads.pickupLocations();
  const today = dayOf(now);
  const wantedPickup = choice.pickupId === undefined || choice.pickupId === '' ? undefined : choice.pickupId.toLowerCase();
  const pickup = wantedPickup === undefined || !isUuid(wantedPickup) ? undefined : pickups.find((p) => p.id === wantedPickup);
  if (pickup !== undefined) {
    const open = (await reads.openSlots('pickup', pickup.id, today, WINDOWS)).filter((s) => opensFor(pickup.hours, s.date, s.starts, s.ends));
    return {
      zones,
      zone: undefined,
      methods: [],
      method: undefined,
      pickups,
      pickup,
      slots: open,
      slot: open.find((s) => s.id === choice.slotId?.toLowerCase()),
      terms: { ...NONE, nameAr: pickup.nameAr, nameEn: pickup.nameEn },
    };
  }
  const zone = zones.find((z) => z.id === choice.zoneId?.toLowerCase()) ?? zones[0];
  const methods = zone === undefined ? [] : await offeredMethods(reads, zone, cart);
  const wanted = choice.methodId === undefined || choice.methodId === '' ? undefined : choice.methodId.toLowerCase();
  const method = methods.find((m) => m.method.id?.toLowerCase() === wanted && wanted !== undefined) ?? methods.find((m) => m.method.id === null) ?? methods[0];
  const open = await reads.openSlots('delivery', null, today, WINDOWS);
  return {
    zones,
    zone,
    methods,
    method,
    pickups,
    pickup: undefined,
    slots: open,
    slot: open.find((s) => s.id === choice.slotId?.toLowerCase()),
    terms: zone === undefined || method === undefined ? undefined : { id: zone.id, nameAr: zone.nameAr, nameEn: zone.nameEn, feeMinor: method.feeMinor, freeThresholdMinor: method.freeThresholdMinor },
  };
}
