// Stock (spec 9.2, PLT-7): a count per variant per location, and the two moves
// an order makes: take (reserve) and give back (release). The taking is ONE
// atomic statement in the database, and variants are locked in the order of
// their id, whatever order the order names them (CAT-3, CAT-4).
//
// The spec has no separate "commit": an order takes its stock when it is made
// (spec 10.2) and gives it back once if it is rejected, expires or is cancelled.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { LocationView, StockLine, StockView } from '../domain/model.ts';
import { crossedLow, isUuid, requireCount, requireDelta, requireLines } from '../domain/stock.ts';
import { asActor, type CatalogContext } from './context.ts';
import type { CatalogTransaction, LevelChange } from './ports.ts';

/** inventory.low (spec 15.1): once, as the count falls through the threshold. */
async function announceLow(tx: CatalogTransaction, change: LevelChange): Promise<void> {
  if (!crossedLow(change.before, change.available, change.threshold)) return;
  await tx.announce({
    type: 'inventory.low',
    entityType: 'inventory_level',
    entityId: change.levelId,
    entityVersion: change.version,
    payload: { variantId: change.variantId, locationId: change.locationId, available: change.available, threshold: change.threshold },
  });
}

/** An id that is no uuid names nothing: it is answered like an id that is absent. */
function knownId(id: string, code: string): string {
  if (!isUuid(id)) throw new AppError('not_found', code);
  return id;
}

function optionalId(id: string | undefined, code: string): string | undefined {
  return id === undefined ? undefined : knownId(id, code);
}

export function listLocations(ctx: CatalogContext, actor: Actor | undefined): Promise<readonly LocationView[]> {
  return asActor(ctx, actor, 'read_inventory', (tx) => tx.locations());
}

export function getStock(ctx: CatalogContext, actor: Actor | undefined, variantId: string): Promise<StockView> {
  return asActor(ctx, actor, 'read_inventory', async (tx) => {
    if (!isUuid(variantId) || !(await tx.variantExists(variantId))) throw new AppError('not_found', 'catalog.variant_not_found');
    const levels = await tx.levels(variantId);
    return { variantId, total: levels.length === 0 ? null : levels.reduce((sum, l) => sum + l.available, 0), levels };
  });
}

export interface SetStockInput {
  readonly variantId: string;
  /** The default location when none is named. */
  readonly locationId?: string | undefined;
  readonly available: number;
  /** Keeps the current threshold when left out. */
  readonly lowThreshold?: number | undefined;
}

export async function setStock(ctx: CatalogContext, actor: Actor | undefined, input: SetStockInput): Promise<StockView> {
  const available = requireCount(input.available);
  const lowThreshold = input.lowThreshold === undefined ? undefined : requireCount(input.lowThreshold);
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_inventory', async (tx, who) => {
    const variantId = knownId(input.variantId, 'catalog.variant_not_found');
    const locationId = optionalId(input.locationId, 'catalog.location_not_found');
    const change = await tx.setStock({ variantId, locationId, available, lowThreshold, who, at });
    await announceLow(tx, change);
    const levels = await tx.levels(variantId);
    return { variantId, total: levels.reduce((sum, l) => sum + l.available, 0), levels };
  });
}

export interface AdjustStockInput {
  readonly variantId: string;
  /** The default location when none is named. */
  readonly locationId?: string | undefined;
  /** What to add to the count (negative to take away): the difference the person made, not the number they typed. */
  readonly delta: number;
  /** The version of the count the person was looking at; a count changed since is refused with `catalog.stock_stale`. */
  readonly expectedVersion: number;
}

/** Changes a count by a difference, so a sale made while the page was open stays (spec 18.2, CAT-10). */
export async function adjustStock(ctx: CatalogContext, actor: Actor | undefined, input: AdjustStockInput): Promise<StockView> {
  const delta = requireDelta(input.delta);
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) throw new AppError('invalid', 'catalog.stock_invalid');
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_inventory', async (tx, who) => {
    const variantId = knownId(input.variantId, 'catalog.variant_not_found');
    const locationId = optionalId(input.locationId, 'catalog.location_not_found');
    const change = await tx.adjustStock({ variantId, locationId, delta, expectedVersion: input.expectedVersion, who, at });
    await announceLow(tx, change);
    const levels = await tx.levels(variantId);
    return { variantId, total: levels.reduce((sum, l) => sum + l.available, 0), levels };
  });
}

export function untrackStock(ctx: CatalogContext, actor: Actor | undefined, variantId: string): Promise<StockView> {
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_inventory', async (tx, who) => {
    const id = knownId(variantId, 'catalog.variant_not_found');
    await tx.untrackStock(id, who, at);
    return { variantId: id, total: null, levels: [] };
  });
}

export interface ReserveInput {
  /** The order that takes the stock: it can take a variant once, and give it back once. */
  readonly orderId: string;
  /** The default location when none is named. */
  readonly locationId?: string | undefined;
  readonly lines: readonly StockLine[];
}

export interface Taken {
  readonly variantId: string;
  readonly locationId: string;
  readonly quantity: number;
}

/** All of the order's lines or none: a line that cannot be had refuses the whole, and the transaction rolls back. */
export async function reserveStock(ctx: CatalogContext, actor: Actor | undefined, input: ReserveInput): Promise<readonly Taken[]> {
  const lines = requireLines(input.lines);
  if (!isUuid(input.orderId)) throw new AppError('invalid', 'catalog.stock_invalid');
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_inventory', async (tx, who) => {
    const locationId = optionalId(input.locationId, 'catalog.location_not_found');
    const changes = await tx.reserve({ orderId: input.orderId, locationId, variantIds: lines.map((l) => l.variantId), quantities: lines.map((l) => l.quantity), who, at });
    for (const change of changes) await announceLow(tx, change);
    return changes.map((c) => ({ variantId: c.variantId, locationId: c.locationId, quantity: c.quantity }));
  });
}

/** Gives back what the order took, to the place it took it. Done again, it does nothing. */
export async function releaseStock(ctx: CatalogContext, actor: Actor | undefined, input: { readonly orderId: string }): Promise<readonly Taken[]> {
  if (!isUuid(input.orderId)) throw new AppError('invalid', 'catalog.stock_invalid');
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_inventory', async (tx, who) => {
    const changes = await tx.release({ orderId: input.orderId, who, at });
    return changes.map((c) => ({ variantId: c.variantId, locationId: c.locationId, quantity: c.quantity }));
  });
}
