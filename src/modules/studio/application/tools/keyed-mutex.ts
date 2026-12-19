// Runs work one at a time per key. The door uses it so two image calls of one
// job cannot both read "7 of 8 used" and both go on. It is per process: the
// money caps stay exact across processes because the ledger's own lock decides
// them; the image COUNT is exact within one door process (spec §12.5).
export interface KeyedMutex {
  run<T>(key: string, work: () => Promise<T>): Promise<T>;
}

export function createKeyedMutex(): KeyedMutex {
  const tails = new Map<string, Promise<void>>();
  return {
    async run<T>(key: string, work: () => Promise<T>): Promise<T> {
      const before = tails.get(key) ?? Promise.resolve();
      const mine = Promise.withResolvers<void>();
      const tail = before.then(() => mine.promise);
      tails.set(key, tail);
      await before;
      try {
        return await work();
      } finally {
        mine.resolve();
        if (tails.get(key) === tail) tails.delete(key);
      }
    },
  };
}
