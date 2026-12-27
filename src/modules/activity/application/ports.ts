// What the activity log needs from the outside (spec 18.13).
import type { Outcome } from '../domain/entry.ts';

export interface ActivityRow {
  readonly id: string;
  /** The line's time as the database wrote it, microseconds kept: it is what the next page starts from. */
  readonly atText: string;
  readonly at: Date;
  readonly actorId: string | null;
  readonly actorKind: string | null;
  readonly action: string;
  readonly outcome: string | null;
}

export interface ActivityQuery {
  readonly limit: number;
  readonly after?: { readonly atText: string; readonly id: string };
  readonly actorId?: string;
  readonly actorKind?: string;
  /** Only these actions. */
  readonly actions?: readonly string[];
  /** Only actions that start with this (the AI tool lines). */
  readonly actionPrefix?: string;
  readonly outcome?: Outcome;
  /** Whole days in the store's time zone, `YYYY-MM-DD`, both included. */
  readonly from?: string;
  readonly to?: string;
}

export interface ActivityReader {
  currencyOf(storeId: string): Promise<string | undefined>;
  lines(storeId: string, zone: string, query: ActivityQuery): Promise<readonly ActivityRow[]>;
  /** The accounts that are on the store's team now, the owner included. */
  team(storeId: string): Promise<readonly string[]>;
}

/** A name for an actor id, for one kind of actor. An id it does not know is left out. */
export type ActorNames = (storeId: string, ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
