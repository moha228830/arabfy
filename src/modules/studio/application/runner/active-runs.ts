// The runs this process is carrying, by job, so a stop can reach the engine
// that is working on one (spec 12.2 rule 5).

export interface ActiveRuns {
  /** Starts tracking; the returned function stops tracking. */
  register(jobId: string, controller: AbortController): () => void;
  /** Aborts the run of the job, if this process has it. */
  abort(jobId: string, reason: unknown): boolean;
  size(): number;
}

export function createActiveRuns(): ActiveRuns {
  const runs = new Map<string, AbortController>();
  return {
    register(jobId, controller) {
      runs.set(jobId, controller);
      return () => {
        if (runs.get(jobId) === controller) runs.delete(jobId);
      };
    },
    abort(jobId, reason) {
      const controller = runs.get(jobId);
      if (controller === undefined) return false;
      controller.abort(reason);
      return true;
    },
    size: () => runs.size,
  };
}
