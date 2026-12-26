// The merchant's use cases (spec 10.1, 7.2): coupons, delivery zones and the
// cash-on-delivery fee. Scope `write_settings` to change, `read_settings` to look;
// the store is the actor's own. Amounts go out as text of minor units, like the
// catalog's prices, so no money passes through a float on its way to the panel.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { parseCoupon, parseMinor, parseZone, type CouponInput, type ZoneInput } from '../domain/merchant-input.ts';
import { isUuid } from '../domain/refs.ts';
import { asActor, type CheckoutContext } from './context.ts';
import type { CheckoutTx, CouponListed, ZoneRecord } from './ports.ts';

export interface CouponView {
  readonly id: string;
  /** None for an automatic discount. */
  readonly code: string | null;
  readonly title: string;
  readonly kind: 'percent' | 'fixed' | 'free_shipping' | 'buy_x_get_y';
  readonly percent: string | null;
  readonly amountMinor: string | null;
  readonly buyQuantity: number | null;
  readonly getQuantity: number | null;
  readonly getPercent: string | null;
  readonly scope: 'order' | 'collections' | 'products';
  readonly scopeIds: readonly string[];
  readonly combinable: boolean;
  readonly automatic: boolean;
  readonly active: boolean;
  readonly maxUses: number | null;
  /** Orders holding the discount now: uses not given back. */
  readonly usedCount: number;
  readonly startsAt: Date | null;
  readonly expiresAt: Date | null;
  readonly minSubtotalMinor: string | null;
  readonly minQuantity: number | null;
  readonly firstOrderOnly: boolean;
  readonly segmentId: string | null;
  readonly perCustomerLimit: number | null;
  readonly createdAt: Date;
}

export interface ZoneView {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly feeMinor: string;
  readonly freeThresholdMinor: string | null;
  readonly active: boolean;
  readonly createdAt: Date;
}

export interface CheckoutSettingsView {
  readonly codFeeEnabled: boolean;
  readonly codFeeMinor: string;
  /** A store with no active zone takes no orders (spec 10.1): the panel warns the merchant when this is 0. */
  readonly activeZones: number;
}

export interface SettingsInput {
  readonly codFeeEnabled: boolean;
  readonly codFeeMinor: string;
}

export interface PageInput {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

export interface Page<T> {
  readonly items: readonly T[];
  /** Pass as `cursor` for the next page; undefined on the last. */
  readonly next: string | undefined;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export function couponViewOf(c: CouponListed): CouponView {
  return {
    id: c.id,
    code: c.code,
    title: c.title,
    kind: c.kind,
    percent: c.percent,
    amountMinor: c.amountMinor === null ? null : c.amountMinor.toString(),
    buyQuantity: c.buyQuantity,
    getQuantity: c.getQuantity,
    getPercent: c.getPercent,
    scope: c.scope,
    scopeIds: c.scopeIds,
    combinable: c.combinable,
    automatic: c.automatic,
    active: c.active,
    maxUses: c.maxUses,
    usedCount: c.usedCount,
    startsAt: c.startsAt,
    expiresAt: c.expiresAt,
    minSubtotalMinor: c.minSubtotalMinor === null ? null : c.minSubtotalMinor.toString(),
    minQuantity: c.minQuantity,
    firstOrderOnly: c.firstOrderOnly,
    segmentId: c.segmentId,
    perCustomerLimit: c.perCustomerLimit,
    createdAt: c.createdAt,
  };
}

export function zoneViewOf(z: ZoneRecord): ZoneView {
  return { id: z.id, nameAr: z.nameAr, nameEn: z.nameEn, feeMinor: z.feeMinor.toString(), freeThresholdMinor: z.freeThresholdMinor === null ? null : z.freeThresholdMinor.toString(), active: z.active, createdAt: z.createdAt };
}

function paging(input: PageInput): { readonly after: string | undefined; readonly limit: number } {
  const limit = input.limit ?? DEFAULT_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new AppError('invalid', 'checkout.limit_invalid');
  if (input.cursor !== undefined && !isUuid(input.cursor)) throw new AppError('invalid', 'checkout.cursor_invalid');
  return { after: input.cursor, limit };
}

function pageOf<T extends { readonly id: string }, V>(rows: readonly T[], limit: number, view: (row: T) => V): Page<V> {
  const items = rows.slice(0, limit);
  return { items: items.map(view), next: rows.length > limit ? items.at(-1)?.id : undefined };
}

function idOf(id: string, code: string): string {
  if (!isUuid(id)) throw new AppError('not_found', code);
  return id.toLowerCase();
}

export async function listCoupons(ctx: CheckoutContext, actor: Actor | undefined, input: PageInput): Promise<Page<CouponView>> {
  const { after, limit } = paging(input);
  return asActor(ctx, actor, 'read_settings', async (tx) => pageOf(await tx.listCoupons(after, limit + 1), limit, couponViewOf));
}

export async function getCoupon(ctx: CheckoutContext, actor: Actor | undefined, id: string): Promise<CouponView> {
  return asActor(ctx, actor, 'read_settings', async (tx) => {
    const found = isUuid(id) ? await tx.coupon(id) : undefined;
    if (found === undefined) throw new AppError('not_found', 'checkout.coupon_not_found');
    return couponViewOf(found);
  });
}

export async function createCoupon(ctx: CheckoutContext, actor: Actor | undefined, input: CouponInput): Promise<CouponView> {
  const fields = parseCoupon(input);
  return asActor(ctx, actor, 'write_settings', async (tx) => {
    const id = ctx.newId();
    await tx.insertCoupon(id, fields, ctx.clock.now());
    const made = await tx.coupon(id);
    if (made === undefined) throw new AppError('internal', 'checkout.coupon_vanished');
    return couponViewOf(made);
  });
}

export async function updateCoupon(ctx: CheckoutContext, actor: Actor | undefined, id: string, input: CouponInput): Promise<CouponView> {
  const fields = parseCoupon(input);
  return asActor(ctx, actor, 'write_settings', async (tx) => {
    const couponId = idOf(id, 'checkout.coupon_not_found');
    if (!(await tx.updateCoupon(couponId, fields, ctx.clock.now()))) throw new AppError('not_found', 'checkout.coupon_not_found');
    const changed = await tx.coupon(couponId);
    if (changed === undefined) throw new AppError('internal', 'checkout.coupon_vanished');
    return couponViewOf(changed);
  });
}

export async function deleteCoupon(ctx: CheckoutContext, actor: Actor | undefined, id: string): Promise<void> {
  return asActor(ctx, actor, 'write_settings', async (tx) => {
    if (!(await tx.deleteCoupon(idOf(id, 'checkout.coupon_not_found')))) throw new AppError('not_found', 'checkout.coupon_not_found');
  });
}

export async function listZones(ctx: CheckoutContext, actor: Actor | undefined, input: PageInput): Promise<Page<ZoneView>> {
  const { after, limit } = paging(input);
  return asActor(ctx, actor, 'read_settings', async (tx) => pageOf(await tx.listZones(after, limit + 1), limit, zoneViewOf));
}

export async function getZone(ctx: CheckoutContext, actor: Actor | undefined, id: string): Promise<ZoneView> {
  return asActor(ctx, actor, 'read_settings', async (tx) => {
    const found = isUuid(id) ? await tx.zone(id) : undefined;
    if (found === undefined || found.archived) throw new AppError('not_found', 'checkout.zone_not_found');
    return zoneViewOf(found);
  });
}

export async function createZone(ctx: CheckoutContext, actor: Actor | undefined, input: ZoneInput): Promise<ZoneView> {
  const fields = parseZone(input);
  return asActor(ctx, actor, 'write_settings', async (tx) => {
    const id = ctx.newId();
    const at = ctx.clock.now();
    await tx.insertZone(id, fields, at);
    return zoneViewOf({ id, ...fields, archived: false, createdAt: at, updatedAt: at });
  });
}

export async function updateZone(ctx: CheckoutContext, actor: Actor | undefined, id: string, input: ZoneInput): Promise<ZoneView> {
  const fields = parseZone(input);
  return asActor(ctx, actor, 'write_settings', async (tx) => {
    const zoneId = idOf(id, 'checkout.zone_not_found');
    if (!(await tx.updateZone(zoneId, fields, ctx.clock.now()))) throw new AppError('not_found', 'checkout.zone_not_found');
    return getZoneIn(tx, zoneId);
  });
}

async function getZoneIn(tx: CheckoutTx, id: string): Promise<ZoneView> {
  const found = await tx.zone(id);
  if (found === undefined) throw new AppError('internal', 'checkout.zone_vanished');
  return zoneViewOf(found);
}

/** Removing a zone archives it: orders placed with it keep naming it (ORD-27). */
export async function deleteZone(ctx: CheckoutContext, actor: Actor | undefined, id: string): Promise<void> {
  return asActor(ctx, actor, 'write_settings', async (tx) => {
    if (!(await tx.archiveZone(idOf(id, 'checkout.zone_not_found'), ctx.clock.now()))) throw new AppError('not_found', 'checkout.zone_not_found');
  });
}

async function settingsIn(tx: CheckoutTx): Promise<CheckoutSettingsView> {
  const cod = await tx.codSettings();
  return { codFeeEnabled: cod.enabled, codFeeMinor: cod.feeMinor.toString(), activeZones: await tx.activeZoneCount() };
}

export async function getCheckoutSettings(ctx: CheckoutContext, actor: Actor | undefined): Promise<CheckoutSettingsView> {
  return asActor(ctx, actor, 'read_settings', settingsIn);
}

export async function saveCheckoutSettings(ctx: CheckoutContext, actor: Actor | undefined, input: SettingsInput): Promise<CheckoutSettingsView> {
  const feeMinor = parseMinor(input.codFeeMinor);
  return asActor(ctx, actor, 'write_settings', async (tx) => {
    await tx.saveCodSettings({ enabled: input.codFeeEnabled, feeMinor }, ctx.clock.now());
    return settingsIn(tx);
  });
}
