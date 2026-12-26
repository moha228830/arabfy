// The merchant's shipping setup (spec 18.7): the methods of a zone and their bands, where a zone reaches, the pickup locations and
// their hours, and the slots. Scope `write_settings` to change, `read_settings` to look. Amounts come in as text of minor units.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { parseMinor } from '../domain/merchant-input.ts';
import { RATE_KINDS, checkBands, foldPlace, type RateBand, type RateKind } from '../domain/rates.ts';
import { isUuid } from '../domain/refs.ts';
import { dayOf, opensFor } from './delivery.ts';
import { asActor, type CheckoutContext } from './context.ts';
import type { LocationFields, MethodFields, MethodRecord, PickupHours, PickupRecord, SlotRecord } from './shipping-ports.ts';

export interface MethodInput {
  readonly nameAr?: string | undefined;
  readonly nameEn?: string | undefined;
  readonly kind: string;
  readonly feeMinor?: string | null | undefined;
  readonly freeThresholdMinor?: string | null | undefined;
  readonly bands?: readonly { readonly upTo?: string | null | undefined; readonly feeMinor: string }[] | undefined;
  readonly active?: boolean | undefined;
  readonly position?: number | undefined;
}

export interface MethodView {
  readonly id: string;
  readonly zoneId: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly kind: RateKind;
  readonly feeMinor: string | null;
  readonly freeThresholdMinor: string | null;
  readonly bands: readonly { readonly upTo: string | null; readonly feeMinor: string }[];
  readonly active: boolean;
  readonly position: number;
}

export interface AreaView {
  readonly id: string;
  readonly zoneId: string;
  readonly country: string;
  readonly region: string;
  readonly city: string;
}

export interface LocationInput {
  readonly nameAr?: string | undefined;
  readonly nameEn?: string | undefined;
  readonly address?: string | undefined;
  readonly phone?: string | undefined;
  readonly active?: boolean | undefined;
  readonly hours?: readonly PickupHours[] | undefined;
}

export interface SlotInput {
  readonly kind: string;
  readonly locationId?: string | null | undefined;
  /** The first day, YYYY-MM-DD. */
  readonly date: string;
  /** How many days from `date` get the same window (1 to 60). */
  readonly days?: number | undefined;
  readonly starts: string;
  readonly ends: string;
  readonly capacity: number;
}

const invalid = (code: string): AppError => new AppError('invalid', code);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

const viewOfMethod = (m: MethodRecord): MethodView => ({
  id: m.id ?? '',
  zoneId: m.zoneId,
  nameAr: m.nameAr,
  nameEn: m.nameEn,
  kind: m.kind,
  feeMinor: m.feeMinor === null ? null : m.feeMinor.toString(),
  freeThresholdMinor: m.freeThresholdMinor === null ? null : m.freeThresholdMinor.toString(),
  bands: m.bands.map((b) => ({ upTo: b.upToMinor === null ? null : b.upToMinor.toString(), feeMinor: b.feeMinor.toString() })),
  active: m.active,
  position: m.position,
});

function parseMethod(zoneId: string, input: MethodInput): MethodFields {
  const nameAr = (input.nameAr ?? '').trim();
  const nameEn = (input.nameEn ?? '').trim();
  if (nameAr === '' && nameEn === '') throw invalid('checkout.method_name_required');
  if (nameAr.length > 100 || nameEn.length > 100) throw invalid('checkout.method_name_too_long');
  const kind = RATE_KINDS.find((k) => k === input.kind);
  if (kind === undefined) throw invalid('checkout.method_kind_invalid');
  const bands: RateBand[] = (input.bands ?? []).map((b) => ({ upToMinor: b.upTo === null || b.upTo === undefined ? null : parseMinor(b.upTo, 'checkout.band_invalid'), feeMinor: parseMinor(b.feeMinor, 'checkout.band_invalid') }));
  checkBands(kind, bands);
  const threshold = input.freeThresholdMinor ?? null;
  const fee = input.feeMinor ?? null;
  if (kind === 'fixed' && fee === null) throw invalid('checkout.method_fee_required');
  return {
    zoneId,
    nameAr,
    nameEn,
    kind,
    feeMinor: kind === 'fixed' && fee !== null ? parseMinor(fee) : null,
    freeThresholdMinor: threshold === null ? null : parseMinor(threshold),
    bands,
    active: input.active ?? true,
    position: Math.min(Math.max(input.position ?? 0, 0), 1000),
  };
}

function parseHours(hours: readonly PickupHours[] | undefined): readonly PickupHours[] {
  const seen = new Set<number>();
  for (const h of hours ?? []) {
    if (!Number.isInteger(h.weekday) || h.weekday < 0 || h.weekday > 6 || seen.has(h.weekday) || !TIME.test(h.opens) || !TIME.test(h.closes) || h.closes <= h.opens) throw invalid('checkout.hours_invalid');
    seen.add(h.weekday);
  }
  return hours ?? [];
}

function parseLocation(input: LocationInput): LocationFields {
  const nameAr = (input.nameAr ?? '').trim();
  const nameEn = (input.nameEn ?? '').trim();
  if (nameAr === '' && nameEn === '') throw invalid('checkout.location_name_required');
  const address = (input.address ?? '').trim();
  const phone = (input.phone ?? '').trim();
  if (nameAr.length > 100 || nameEn.length > 100 || address.length > 300 || phone.length > 30) throw invalid('checkout.location_too_long');
  return { nameAr, nameEn, address, phone, active: input.active ?? true, hours: parseHours(input.hours) };
}

const idOf = (id: string, code: string): string => {
  if (!isUuid(id)) throw new AppError('not_found', code);
  return id;
};

function addDays(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

export interface ShippingSetup {
  listMethods(actor: Actor | undefined, zoneId: string): Promise<readonly MethodView[]>;
  createMethod(actor: Actor | undefined, zoneId: string, input: MethodInput): Promise<MethodView>;
  updateMethod(actor: Actor | undefined, zoneId: string, id: string, input: MethodInput): Promise<MethodView>;
  deleteMethod(actor: Actor | undefined, id: string): Promise<void>;
  listAreas(actor: Actor | undefined, zoneId: string): Promise<readonly AreaView[]>;
  addArea(actor: Actor | undefined, zoneId: string, input: { readonly country: string; readonly region?: string | undefined; readonly city?: string | undefined }): Promise<AreaView>;
  removeArea(actor: Actor | undefined, id: string): Promise<void>;
  listLocations(actor: Actor | undefined): Promise<readonly PickupRecord[]>;
  createLocation(actor: Actor | undefined, input: LocationInput): Promise<PickupRecord>;
  updateLocation(actor: Actor | undefined, id: string, input: LocationInput): Promise<PickupRecord>;
  deleteLocation(actor: Actor | undefined, id: string): Promise<void>;
  listSlots(actor: Actor | undefined, fromDate?: string): Promise<readonly SlotRecord[]>;
  createSlots(actor: Actor | undefined, input: SlotInput): Promise<readonly SlotRecord[]>;
  updateSlot(actor: Actor | undefined, id: string, patch: { readonly capacity?: number | undefined; readonly active?: boolean | undefined }): Promise<void>;
}

const zoneChecked = async (tx: { zoneExists(id: string): Promise<boolean> }, zoneId: string): Promise<string> => {
  if (!isUuid(zoneId) || !(await tx.zoneExists(zoneId))) throw new AppError('not_found', 'checkout.zone_not_found');
  return zoneId;
};
const methodIn = async (tx: { listMethods(z: string): Promise<readonly MethodRecord[]> }, zoneId: string, id: string): Promise<MethodView> => {
  const found = (await tx.listMethods(zoneId)).find((m) => m.id === id);
  if (found === undefined) throw new AppError('internal', 'checkout.method_vanished');
  return viewOfMethod(found);
};

export function createShippingSetup(ctx: CheckoutContext): ShippingSetup {
  return {
    listMethods: (actor, zoneId) => asActor(ctx, actor, 'read_settings', async (tx) => (await tx.listMethods(await zoneChecked(tx, zoneId))).map(viewOfMethod)),

    createMethod: (actor, zoneId, input) =>
      asActor(ctx, actor, 'write_settings', async (tx) => {
        const fields = parseMethod(await zoneChecked(tx, zoneId), input);
        const id = ctx.newId();
        await tx.insertMethod(id, fields, ctx.clock.now());
        return methodIn(tx, zoneId, id);
      }),

    updateMethod: (actor, zoneId, id, input) =>
      asActor(ctx, actor, 'write_settings', async (tx) => {
        const fields = parseMethod(await zoneChecked(tx, zoneId), input);
        if (!(await tx.updateMethod(idOf(id, 'checkout.method_not_found'), fields, ctx.clock.now()))) throw new AppError('not_found', 'checkout.method_not_found');
        return methodIn(tx, zoneId, id);
      }),

    deleteMethod: (actor, id) =>
      asActor(ctx, actor, 'write_settings', async (tx) => {
        if (!(await tx.archiveMethod(idOf(id, 'checkout.method_not_found'), ctx.clock.now()))) throw new AppError('not_found', 'checkout.method_not_found');
      }),

    listAreas: (actor, zoneId) => asActor(ctx, actor, 'read_settings', async (tx) => tx.listAreas(await zoneChecked(tx, zoneId))),

    addArea: (actor, zoneId, input) =>
      asActor(ctx, actor, 'write_settings', async (tx) => {
        const area = { zoneId: await zoneChecked(tx, zoneId), country: input.country.trim(), region: (input.region ?? '').trim(), city: (input.city ?? '').trim() };
        if (area.country === '' || foldPlace(area.country) === '') throw invalid('checkout.area_country_required');
        if (area.country.length > 80 || area.region.length > 80 || area.city.length > 80) throw invalid('checkout.area_too_long');
        if ((await tx.listAreas(zoneId)).length >= 200) throw invalid('checkout.areas_too_many');
        const id = ctx.newId();
        await tx.insertArea(id, area);
        return { id, ...area };
      }),

    removeArea: (actor, id) =>
      asActor(ctx, actor, 'write_settings', async (tx) => {
        if (!(await tx.deleteArea(idOf(id, 'checkout.area_not_found')))) throw new AppError('not_found', 'checkout.area_not_found');
      }),

    listLocations: (actor) => asActor(ctx, actor, 'read_settings', (tx) => tx.listLocations()),

    createLocation: (actor, input) =>
      asActor(ctx, actor, 'write_settings', async (tx) => {
        const fields = parseLocation(input);
        const id = ctx.newId();
        await tx.insertLocation(id, fields, ctx.clock.now());
        return { id, ...fields, archived: false };
      }),

    updateLocation: (actor, id, input) =>
      asActor(ctx, actor, 'write_settings', async (tx) => {
        const fields = parseLocation(input);
        if (!(await tx.updateLocation(idOf(id, 'checkout.location_not_found'), fields, ctx.clock.now()))) throw new AppError('not_found', 'checkout.location_not_found');
        return { id, ...fields, archived: false };
      }),

    deleteLocation: (actor, id) =>
      asActor(ctx, actor, 'write_settings', async (tx) => {
        if (!(await tx.archiveLocation(idOf(id, 'checkout.location_not_found'), ctx.clock.now()))) throw new AppError('not_found', 'checkout.location_not_found');
      }),

    listSlots: (actor, fromDate) => asActor(ctx, actor, 'read_settings', (tx) => tx.listSlots(fromDate ?? dayOf(ctx.clock.now()), 500)),

    createSlots: (actor, input) =>
      asActor(ctx, actor, 'write_settings', async (tx) => {
        const kind = input.kind === 'delivery' || input.kind === 'pickup' ? input.kind : undefined;
        if (kind === undefined) throw invalid('checkout.slot_kind_invalid');
        if (!DATE.test(input.date) || Number.isNaN(new Date(`${input.date}T00:00:00Z`).getTime()) || !TIME.test(input.starts) || !TIME.test(input.ends) || input.ends <= input.starts) throw invalid('checkout.slot_window_invalid');
        if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 10_000) throw invalid('checkout.slot_capacity_invalid');
        const days = input.days ?? 1;
        if (!Number.isInteger(days) || days < 1 || days > 60) throw invalid('checkout.slot_days_invalid');
        const locationId = kind === 'pickup' ? (input.locationId ?? null) : null;
        let hours: readonly PickupHours[] = [];
        if (kind === 'pickup') {
          const location = locationId !== null && isUuid(locationId) ? (await tx.listLocations()).find((l) => l.id === locationId) : undefined;
          if (location === undefined) throw new AppError('not_found', 'checkout.location_not_found');
          hours = location.hours;
        }
        const made: SlotRecord[] = [];
        for (let day = 0; day < days; day += 1) {
          const date = addDays(input.date, day);
          // A pickup window is inside the location's opening hours; a day it is closed gets no slot.
          if (kind === 'pickup' && !opensFor(hours, date, input.starts, input.ends)) {
            if (days === 1) throw invalid('checkout.slot_outside_hours');
            continue;
          }
          const id = ctx.newId();
          const fields = { kind, locationId, date, starts: input.starts, ends: input.ends, capacity: input.capacity, active: true } as const;
          if (await tx.insertSlot(id, fields, ctx.clock.now())) made.push({ id, ...fields, booked: 0 });
        }
        if (made.length === 0) throw new AppError('conflict', 'checkout.slot_exists');
        return made;
      }),

    updateSlot: (actor, id, patch) =>
      asActor(ctx, actor, 'write_settings', async (tx) => {
        if (patch.capacity !== undefined && (!Number.isInteger(patch.capacity) || patch.capacity < 1 || patch.capacity > 10_000)) throw invalid('checkout.slot_capacity_invalid');
        const slot = await tx.slot(idOf(id, 'checkout.slot_not_found'));
        if (slot === undefined) throw new AppError('not_found', 'checkout.slot_not_found');
        if (patch.capacity !== undefined && patch.capacity < slot.booked) throw new AppError('conflict', 'checkout.slot_below_booked');
        await tx.updateSlot(id, patch);
      }),
  };
}
