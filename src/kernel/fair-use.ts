// A hit counter shared by every process of the program (spec 16, fair use). The abuse limits of
// the storefront, the shopper's heavy routes and the public page's forms all ask the same
// question on the hot path: "is this key over its limit in this window?". Asking Postgres
// each time would put a round trip in front of every request, even one the page cache could
// answer, so the question is answered from memory and the database is told in batches:
//
//   hit()    counts in this process and decides at once, from what this process has counted
//            plus what the OTHER processes had counted at its last flush: no I/O, ever.
//   flush()  once a second, one statement writes every count that changed since the last
//            flush and returns each key's total, so the next decisions know the others' share.
//
// The price of that is a bounded blindness: a process learns what another has used at its next
// flush, so with N processes a window may let through about N times the limit in its first
// second, and a limit never fails a request that was under it. That is what a fair-use cap and
// a brute-force budget need; an exact count would not be worth a round trip per request.
// A window is a fixed slice of the clock (epoch-aligned), the same in every process.
import type { Clock } from './clock.ts';

export interface CounterRow {
  readonly key: string;
  /** Epoch milliseconds at which the window began. */
  readonly windowStart: number;
  readonly windowMs: number;
  /** Hits to add to this window. */
  readonly delta: number;
}

export interface CounterTotal {
  readonly key: string;
  readonly windowStart: number;
  /** The window's total over every process, this write included. */
  readonly total: number;
}

/** Where the totals live. Postgres in the program (fair-use-store.ts); absent, a process counts alone. */
export interface CounterStore {
  add(rows: readonly CounterRow[]): Promise<readonly CounterTotal[]>;
  /** Forgets every window that ended before this instant (epoch ms). */
  sweep(endedBeforeMs: number): Promise<void>;
}

export interface SharedCounterOptions {
  readonly clock: Clock;
  readonly store?: CounterStore;
  /** How often `start()` flushes. Default one second. */
  readonly flushMs?: number;
  /** Told when a flush or a sweep fails: the counts are kept and written with the next flush. */
  readonly onError?: (error: unknown) => void;
  /** The most keys kept at once; past it the windows that are over go, then the oldest. Default 20 000. */
  readonly maxKeys?: number;
}

export interface SharedCounter {
  /** Counts one hit. Undefined while the key is within its limit; else the seconds until its window ends. */
  hit(key: string, limit: number, windowMs: number): number | undefined;
  /** Hits counted in the key's current window, this process's and the others' as of the last flush. Reads memory only. */
  used(key: string, windowMs: number): number;
  /** Takes back one hit of the window the key is in now: the work it was counted for turned out to cost nothing (a page the cache answered). */
  release(key: string, windowMs: number): void;
  flush(): Promise<void>;
  /** Flushes on a timer (it does not keep the process alive). */
  start(): void;
  /** Stops the timer and writes what is left. */
  stop(): Promise<void>;
  /** Keys held in memory. */
  size(): number;
}

interface Entry {
  readonly windowStart: number;
  readonly windowMs: number;
  /** Hits counted by this process in this window. */
  local: number;
  /** The part of `local` already written to the store. */
  written: number;
  /** What the other processes had counted when this one last wrote. */
  others: number;
}

const DEFAULT_FLUSH_MS = 1000;
const DEFAULT_MAX_KEYS = 20_000;
const SWEEP_EVERY_MS = 60_000;
/** A window is kept this long after it ends, so a late flush still lands in it. */
const SWEEP_GRACE_MS = 60_000;

export function createSharedCounter(options: SharedCounterOptions): SharedCounter {
  const { clock, store } = options;
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const entries = new Map<string, Entry>();
  // What changed since the last flush, by key.
  const dirty = new Set<string>();
  // Windows replaced before their counts were written: written with the next flush.
  let replaced: { key: string; entry: Entry }[] = [];
  let timer: NodeJS.Timeout | undefined;
  let flushing: Promise<void> = Promise.resolve();
  let sweptAt = clock.now().getTime();

  function makeRoom(now: number): void {
    if (entries.size < maxKeys) return;
    for (const [key, entry] of entries) {
      if (entry.windowStart + entry.windowMs <= now && !dirty.has(key)) entries.delete(key);
    }
    // Still full: the oldest go. Their unwritten counts are lost, which only loosens a limit.
    for (const key of entries.keys()) {
      if (entries.size < maxKeys) break;
      entries.delete(key);
      dirty.delete(key);
    }
  }

  function hit(key: string, limit: number, windowMs: number): number | undefined {
    const now = clock.now().getTime();
    const windowStart = Math.floor(now / windowMs) * windowMs;
    let entry = entries.get(key);
    if (entry === undefined || entry.windowStart !== windowStart || entry.windowMs !== windowMs) {
      // The old window of this key is over; what it had not written is written by its own flush row below.
      if (entry !== undefined && dirty.has(key)) replaced.push({ key, entry });
      makeRoom(now);
      entry = { windowStart, windowMs, local: 0, written: 0, others: 0 };
      entries.set(key, entry);
    }
    entry.local += 1;
    dirty.add(key);
    if (entry.local + entry.others <= limit) return undefined;
    return Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
  }

  function used(key: string, windowMs: number): number {
    const entry = entries.get(key);
    if (entry === undefined || entry.windowStart !== Math.floor(clock.now().getTime() / windowMs) * windowMs || entry.windowMs !== windowMs) return 0;
    return entry.local + entry.others;
  }

  function release(key: string, windowMs: number): void {
    const entry = entries.get(key);
    if (entry === undefined || entry.windowStart !== Math.floor(clock.now().getTime() / windowMs) * windowMs || entry.windowMs !== windowMs) return;
    if (entry.local > 0) entry.local -= 1;
    dirty.add(key);
  }

  async function writeOnce(): Promise<void> {
    if (store === undefined) {
      dirty.clear();
      replaced = [];
      return;
    }
    const batch: { key: string; entry: Entry; delta: number }[] = [];
    for (const { key, entry } of replaced) batch.push({ key, entry, delta: entry.local - entry.written });
    replaced = [];
    for (const key of dirty) {
      const entry = entries.get(key);
      if (entry !== undefined) batch.push({ key, entry, delta: entry.local - entry.written });
    }
    dirty.clear();
    const rows = batch.filter((b) => b.delta > 0).toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.entry.windowStart - b.entry.windowStart));
    const now = clock.now().getTime();
    if (rows.length > 0) {
      try {
        const totals = await store.add(rows.map((b) => ({ key: b.key, windowStart: b.entry.windowStart, windowMs: b.entry.windowMs, delta: b.delta })));
        const byWindow = new Map(totals.map((t) => [`${t.key}\0${String(t.windowStart)}`, t.total]));
        for (const { key, entry, delta } of rows) {
          entry.written += delta;
          const total = byWindow.get(`${key}\0${String(entry.windowStart)}`);
          if (total !== undefined) entry.others = Math.max(0, total - entry.written);
        }
      } catch (error) {
        // Keep the counts for the next flush: they are still local - written.
        for (const { key, entry } of rows) {
          if (entries.get(key) === entry) dirty.add(key);
          else replaced.push({ key, entry });
        }
        options.onError?.(error);
      }
    }
    if (now - sweptAt >= SWEEP_EVERY_MS) {
      sweptAt = now;
      await store.sweep(now - SWEEP_GRACE_MS).catch((error: unknown) => options.onError?.(error));
    }
  }

  function flush(): Promise<void> {
    // One flush at a time, in order: two running together would count a delta twice.
    flushing = flushing.then(writeOnce, writeOnce);
    return flushing;
  }

  return {
    hit,
    used,
    release,
    flush,
    start() {
      if (timer !== undefined || store === undefined) return;
      timer = setInterval(() => void flush(), options.flushMs ?? DEFAULT_FLUSH_MS);
      timer.unref();
    },
    async stop() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      await flush();
    },
    size: () => entries.size,
  };
}
