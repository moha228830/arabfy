// The background tracking sweep (spec 18.7.1, CAR-10). A carrier that sends no notifications (Aramex) is asked, on a timer, about the open
// parcels it holds, and a waybill a carrier answered as pending is completed. The sweep lives here, in the base, not in an app: an app
// only answers when it is asked. It is gentle: a few parcels for each store at a time, none asked about twice within the wait, and a
// parcel is claimed by one conditional update, so two instances, or two sweeps at once, never ask about the same parcel in the same wait.
// It stops asking about a parcel when it is delivered, returned or cancelled, or when 30 days have passed since its waybill.
import type { OrdersContext } from './context.ts';
import { followCarrier } from './waybills.ts';

export const SWEEP_DEFAULTS = { everyMs: 5 * 60_000, maxAgeMs: 30 * 24 * 3_600_000, perStore: 10, limit: 100 } as const;

export interface SweepOptions {
  /** The carrier apps that send no notifications, whose open parcels are asked about. */
  readonly apps: readonly string[];
  readonly everyMs?: number;
  readonly maxAgeMs?: number;
  readonly perStore?: number;
  readonly limit?: number;
}

export interface SweepResult {
  /** The parcels this sweep asked a carrier about. */
  readonly asked: number;
  /** Of them, the carrier could not be asked or refused. */
  readonly failed: number;
  /** The parcels another worker claimed first. */
  readonly skipped: number;
}

const SYSTEM = { kind: 'system', id: 'carrier-sweep' } as const;

export async function sweepCarrierTracking(ctx: OrdersContext, options: SweepOptions): Promise<SweepResult> {
  const everyMs = options.everyMs ?? SWEEP_DEFAULTS.everyMs;
  const now = ctx.clock.now();
  const due = await ctx.repository.dueCarrierPolls({ apps: options.apps, now, everyMs, maxAgeMs: options.maxAgeMs ?? SWEEP_DEFAULTS.maxAgeMs, perStore: options.perStore ?? SWEEP_DEFAULTS.perStore, limit: options.limit ?? SWEEP_DEFAULTS.limit });
  let asked = 0;
  let failed = 0;
  let skipped = 0;
  for (const parcel of due) {
    // The claim is one conditional update: of two workers that listed this parcel, one gets it.
    const claimed = await ctx.repository.inStore(parcel.storeId, { who: SYSTEM, at: now }, (tx) => tx.claimCarrierPoll(parcel.shipmentId, everyMs));
    if (!claimed) {
      skipped += 1;
      continue;
    }
    asked += 1;
    try {
      await followCarrier(ctx, parcel.storeId, parcel.shipmentId, { waybill: parcel.waybill, app: parcel.carrierApp, pending: parcel.pending });
    } catch {
      // One carrier that is down, or a store whose keys went bad, must not hold up the others: the parcel is asked again after the wait.
      failed += 1;
    }
  }
  return { asked, failed, skipped };
}
