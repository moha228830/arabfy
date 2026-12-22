// Who the data tools act as (spec 12.5, 15.1): the job itself, an `ai_job` actor
// in the job's store, holding only what the job's token was asked for. It holds
// no orders, customers, settings, staff or plan scope, whatever the requester
// held: the tools cannot reach what no scope of the job names.
import { withImpliedReads, type Actor, type Scope } from '../../../../kernel/actor.ts';
import type { JobScope, JobTokenClaims } from '../../domain/usage.ts';

const SCOPES_OF: Readonly<Record<JobScope, readonly Scope[]>> = {
  // The theme scope reads what the theme draws; it writes no data.
  theme: ['read_products', 'read_content'],
  catalog: ['write_products'],
  content: ['write_content'],
};

export function aiActorFor(claims: Pick<JobTokenClaims, 'jobId' | 'storeId' | 'accountId' | 'scopes'>): Actor {
  return {
    kind: 'ai_job',
    id: claims.jobId,
    storeId: claims.storeId,
    scopes: withImpliedReads(claims.scopes.flatMap((scope) => SCOPES_OF[scope])),
    onBehalfOf: claims.accountId,
  };
}

/** What the data check may read of a job's drafts: nothing is written with it. */
export function aiReaderFor(job: { readonly id: string; readonly storeId: string }): Actor {
  return { kind: 'ai_job', id: job.id, storeId: job.storeId, scopes: new Set<Scope>(['read_products', 'read_content']) };
}

/**
 * Who removes a finished-badly job's drafts: the job itself, holding the two write scopes the clean-up needs and
 * nothing else. The modules refuse anyone but the job whose drafts they are, so this actor can reach its own
 * untouched drafts in its own store and no other row.
 */
export function aiCleanerFor(job: { readonly id: string; readonly storeId: string }): Actor {
  return { kind: 'ai_job', id: job.id, storeId: job.storeId, scopes: withImpliedReads(['write_products', 'write_content']) };
}
