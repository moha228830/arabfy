// In-flight requests per job, so a stop can cancel them at once (spec §12.2 rule
// 5: spending must end within 20 seconds). A revoked token already stops the NEXT
// request; this ends the ones already running.

export interface AbortRegistry {
  /** Starts tracking a request of the job; the returned function stops tracking it. */
  track(jobId: string, controller: AbortController): () => void;
  /** Aborts every in-flight request of the job; returns how many. */
  abortJob(jobId: string): number;
}

/** The reason an in-flight request is aborted with when its job is stopped. */
export class JobStoppedError extends Error {
  constructor() {
    super('job stopped');
    this.name = 'JobStoppedError';
  }
}

export function createAbortRegistry(): AbortRegistry {
  const byJob = new Map<string, Set<AbortController>>();
  return {
    track(jobId, controller) {
      const set = byJob.get(jobId) ?? new Set<AbortController>();
      set.add(controller);
      byJob.set(jobId, set);
      return () => {
        set.delete(controller);
        if (set.size === 0 && byJob.get(jobId) === set) byJob.delete(jobId);
      };
    },
    abortJob(jobId) {
      const set = byJob.get(jobId);
      if (set === undefined) return 0;
      const all = [...set];
      for (const controller of all) controller.abort(new JobStoppedError());
      return all.length;
    },
  };
}

/** The registry the process shares: the relay uses it unless a test gives its own. */
export const sharedAbortRegistry: AbortRegistry = createAbortRegistry();

/** Aborts every in-flight relay request of the job (the stop path calls this). */
export function abortJob(jobId: string): number {
  return sharedAbortRegistry.abortJob(jobId);
}
