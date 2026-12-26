// The carriers' cash on delivery (spec 18.7.1). The base collects the cash of a parcel when it is delivered; the carrier holds it until it
// pays the merchant. This lists, per carrier, what is owed (delivered parcels with their cash collected and no settlement), and records a
// payment the merchant received: its amount, date, the carrier's reference and the parcels it paid for. The amount is never more than the
// parcels collected and a parcel is settled once: both are the database's rules too, so no code path gets around them.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { MAX_SETTLEMENT_PARCELS, type CarrierOwed, type CarrierSettlements, type OwedParcel, type SettlementCandidate, type SettlementInput, type SettlementView } from '../domain/settlements.ts';
import { asActor, isUuid, type OrdersContext } from './context.ts';
import type { OrdersTransaction } from './ports.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const MINOR = /^[1-9]\d{0,17}$/u;

/** What each candidate parcel collected: the order's total shared by the value of its parcels, as the order page shows it. */
async function collectedOf(tx: OrdersTransaction, candidates: readonly SettlementCandidate[]): Promise<ReadonlyMap<string, bigint>> {
  const collected = new Map<string, bigint>();
  for (const orderId of new Set(candidates.map((c) => c.orderId))) {
    for (const shipment of await tx.shipmentsOf(orderId)) collected.set(shipment.id, BigInt(shipment.dueMinor));
  }
  return collected;
}

function owedOf(candidates: readonly SettlementCandidate[], collected: ReadonlyMap<string, bigint>): readonly CarrierOwed[] {
  const byCarrier = new Map<string, { currency: string; parcels: OwedParcel[]; sum: bigint }>();
  for (const c of candidates) {
    const amount = collected.get(c.shipmentId) ?? 0n;
    if (amount <= 0n) continue;
    const entry = byCarrier.get(c.carrierApp) ?? { currency: c.currency, parcels: [], sum: 0n };
    entry.parcels.push({ shipmentId: c.shipmentId, orderId: c.orderId, orderNumber: c.orderNumber, waybill: c.waybill, collectedMinor: amount.toString() });
    entry.sum += amount;
    byCarrier.set(c.carrierApp, entry);
  }
  return [...byCarrier.entries()].map(([carrierApp, e]) => ({ carrierApp, currency: e.currency, owedMinor: e.sum.toString(), parcels: e.parcels }));
}

/** What each carrier owes, and what the merchant recorded it paid. */
export function carrierSettlements(ctx: OrdersContext, actor: Actor | undefined): Promise<CarrierSettlements> {
  return asActor(ctx, actor, 'read_orders', async (tx) => {
    const candidates = await tx.settlementCandidates(undefined);
    return { carriers: owedOf(candidates, await collectedOf(tx, candidates)), settlements: await tx.settlementsRecorded() };
  });
}

/** Records a payment from a carrier for parcels it collected cash on. */
export function recordSettlement(ctx: OrdersContext, actor: Actor | undefined, input: SettlementInput): Promise<SettlementView> {
  return asActor(ctx, actor, 'write_orders', async (tx, who, at) => {
    const ids = [...new Set(input.shipmentIds)];
    const reference = (input.reference ?? '').trim();
    if (ids.length === 0 || ids.length > MAX_SETTLEMENT_PARCELS || ids.some((id) => !isUuid(id))) throw new AppError('invalid', 'orders.settlement_parcels_invalid');
    if (!MINOR.test(input.amountMinor)) throw new AppError('invalid', 'orders.settlement_amount_invalid');
    if (!DATE.test(input.settledOn) || Number.isNaN(Date.parse(`${input.settledOn}T00:00:00Z`)) || input.settledOn > new Date(at.getTime() + 24 * 3_600_000).toISOString().slice(0, 10)) throw new AppError('invalid', 'orders.settlement_date_invalid');
    if (reference.length > 120 || input.carrierApp === '' || input.carrierApp.length > 60) throw new AppError('invalid', 'orders.settlement_text_invalid');
    const candidates = (await tx.settlementCandidates(input.carrierApp)).filter((c) => ids.includes(c.shipmentId));
    // A parcel that is not delivered, has no cash collected, is another carrier's or is already in a settlement is not a candidate.
    if (candidates.length !== ids.length) throw new AppError('conflict', 'orders.settlement_parcel_invalid');
    const collected = await collectedOf(tx, candidates);
    const parcels = candidates.map((c) => ({ shipmentId: c.shipmentId, collectedMinor: collected.get(c.shipmentId) ?? 0n }));
    if (parcels.some((p) => p.collectedMinor <= 0n)) throw new AppError('conflict', 'orders.settlement_parcel_invalid');
    const amountMinor = BigInt(input.amountMinor);
    if (amountMinor > parcels.reduce((sum, p) => sum + p.collectedMinor, 0n)) throw new AppError('conflict', 'orders.settlement_exceeds');
    const id = ctx.newId();
    const currency = candidates[0]?.currency ?? '';
    await tx.insertSettlement({ id, carrierApp: input.carrierApp, amountMinor, currency, settledOn: input.settledOn, reference, recordedBy: `${who.kind}:${who.id}`.slice(0, 80), parcels });
    return { id, carrierApp: input.carrierApp, amountMinor: input.amountMinor, currency, settledOn: input.settledOn, reference, parcelCount: parcels.length, createdAt: at };
  });
}
