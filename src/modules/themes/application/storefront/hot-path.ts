// The storefront's hot path (spec 18.1): what lets a page that is already rendered be served without one
// query, on any number of instances. A process remembers two small things for a few seconds only: which store
// a host is (an unknown host too), and which revision a store's pages are at. The database owns both; the
// memory is a copy that expires, and a change reaches an instance the next time its copy is asked for after it
// ran out (the freshness bound, `HOT_TTL_MS`, is under the 5 seconds the spec allows). A page kept in the page
// cache is keyed by the revision, so a changed page is a new key and the old one is never asked for again.
import type { ResolvedStore } from '../../../../kernel/db/index.ts';
import { systemClock, type Clock } from '../../../../kernel/clock.ts';
import { createSingleFlight } from '../../../../kernel/single-flight.ts';
import type { RevisionSource, StoreDirectory } from './ports.ts';
import type { PageResponse } from './types.ts';

/** How long a copy of the database's answer is believed. Spec 18.1 allows a change 5 seconds to show; this leaves room for the read itself. */
export const HOT_TTL_MS = 3_000;
/** The most hosts and stores a process remembers; the oldest goes first, so a flood of made-up hosts cannot grow it. */
const MAX_REMEMBERED = 20_000;

export interface HotPath {
  /** The store directory with a memory in front of it. */
  readonly stores: StoreDirectory;
  /** The store's revision: remembered, or read once however many ask. */
  revision(storeId: string): Promise<number>;
  /** A revision a read of the facts has just seen: the memory moves forward to it, never back. */
  observe(storeId: string, revision: number): void;
  /** Runs `render` once for a page key, however many requests want that page at the moment. */
  render(key: string, render: () => Promise<PageResponse>): Promise<PageResponse>;
}

export interface HotPathOptions {
  readonly stores: StoreDirectory;
  readonly revisions: RevisionSource;
  readonly clock?: Clock;
  readonly ttlMs?: number;
}

interface Remembered<V> {
  get(key: string): { readonly value: V } | undefined;
  set(key: string, value: V): void;
}

function remember<V>(clock: Clock, ttlMs: number): Remembered<V> {
  // disposable-cache: keyed by the host or the store id; every entry dies `ttlMs` after it was read from the database, which is the only thing that can change it, and the count is bounded.
  const entries = new Map<string, { readonly value: V; readonly until: number }>();
  return {
    get(key) {
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      if (entry.until <= clock.now().getTime()) {
        entries.delete(key);
        return undefined;
      }
      return entry;
    },
    set(key, value) {
      // Deleted first so the key goes to the end: the first key is always the oldest.
      entries.delete(key);
      entries.set(key, { value, until: clock.now().getTime() + ttlMs });
      const oldest = entries.keys().next();
      if (entries.size > MAX_REMEMBERED && oldest.done !== true) entries.delete(oldest.value);
    },
  };
}

export function createHotPath(options: HotPathOptions): HotPath {
  const clock = options.clock ?? systemClock;
  const ttlMs = options.ttlMs ?? HOT_TTL_MS;
  const hosts = remember<ResolvedStore | undefined>(clock, ttlMs);
  const revisions = remember<number>(clock, ttlMs);
  const hostReads = createSingleFlight<ResolvedStore | undefined>();
  const revisionReads = createSingleFlight<number>();
  const renders = createSingleFlight<PageResponse>();

  return {
    stores: {
      async resolve(subdomain) {
        const known = hosts.get(subdomain);
        if (known !== undefined) return known.value;
        return hostReads.run(subdomain, async () => {
          const store = await options.stores.resolve(subdomain);
          hosts.set(subdomain, store);
          return store;
        });
      },
    },
    async revision(storeId) {
      const known = revisions.get(storeId);
      if (known !== undefined) return known.value;
      return revisionReads.run(storeId, async () => {
        const revision = await options.revisions.read(storeId);
        revisions.set(storeId, revision);
        return revision;
      });
    },
    observe(storeId, revision) {
      revisions.set(storeId, Math.max(revision, revisions.get(storeId)?.value ?? 0));
    },
    render: (key, render) => renders.run(key, render),
  };
}
