// Reading a store's job history (spec 12.2 rule 7: the editor's screen is computed from the
// job's own rows and events). Newest first; the editor looks at the first, the version list
// at the ones that succeeded.
import type { JobsContext } from './context.ts';
import type { JobRecord } from './ports.ts';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export function recentJobs(ctx: JobsContext, input: { readonly storeId: string; readonly limit?: number }): Promise<readonly JobRecord[]> {
  const limit = Math.min(Math.max(1, Math.trunc(input.limit ?? DEFAULT_LIMIT)), MAX_LIMIT);
  return ctx.store.inTransaction(input.storeId, (tx) => tx.recentJobs(limit));
}
