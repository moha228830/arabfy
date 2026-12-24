// Callers that ask for the same thing at the same moment share one run of the work: a page that many
// visitors want after a change is rendered once, a store the memory forgot is looked up once.

export interface SingleFlight<T> {
  /** Runs `work` unless a run for `key` is already under way; then waits for that one and gets its answer (or its failure). */
  run(key: string, work: () => Promise<T>): Promise<T>;
}

export function createSingleFlight<T>(): SingleFlight<T> {
  // disposable-cache: keyed by what is being asked for, holds only the promise of work under way, and
  // forgets it the moment it settles; losing the map loses only the sharing, never an answer.
  const underWay = new Map<string, Promise<T>>();
  return {
    run(key, work) {
      const shared = underWay.get(key);
      if (shared !== undefined) return shared;
      const started = work().finally(() => underWay.delete(key));
      underWay.set(key, started);
      return started;
    },
  };
}
