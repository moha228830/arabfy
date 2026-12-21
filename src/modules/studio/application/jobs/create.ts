// Creating a job (spec 12.2 rule 2): one active job per store, and the token
// the workshop will present, issued in the same transaction.
import type { JobKind } from '../../domain/job.ts';
import { JOB_SCOPES, type JobScope } from '../../domain/usage.ts';
import type { JobsContext } from './context.ts';
import type { JobRecord } from './ports.ts';
import { hashJobToken, initialTokenExpiry, newJobToken } from './token.ts';

export const MAX_REQUEST_CHARACTERS = 20_000;

export interface CreateJobInput {
  readonly storeId: string;
  readonly accountId: string;
  readonly kind: JobKind;
  readonly request: string;
  readonly scopes: readonly JobScope[];
  /** The head of the store's working draft (or the published version) when the job is queued: what the build starts from. */
  readonly baseThemeVersionId?: string;
  /** The page language the merchant asked in. */
  readonly uiLocale?: 'ar' | 'en';
}

export type CreateJobResult =
  | {
      readonly ok: true;
      readonly job: JobRecord;
      /** Shown once, to the workshop; only its hash is stored. */
      readonly token: string;
    }
  | { readonly ok: false; readonly reason: 'active_job_exists' | 'invalid_request' };

function validScopes(scopes: readonly JobScope[]): boolean {
  return scopes.length > 0 && scopes.every((s) => JOB_SCOPES.includes(s));
}

export async function createJob(ctx: JobsContext, input: CreateJobInput): Promise<CreateJobResult> {
  // UTF-16 units, never fewer than the code points the database counts: stricter, so it can never disagree upward.
  const length = input.request.length;
  if (length < 1 || length > MAX_REQUEST_CHARACTERS || !validScopes(input.scopes)) {
    return { ok: false, reason: 'invalid_request' };
  }
  const now = ctx.clock.now();
  const id = ctx.newId();
  // Read before the transaction: the head is the themes' to say, and a job that starts from an older one is refused later by the base rule.
  const base = input.baseThemeVersionId ?? (await ctx.headOf?.(input.storeId));
  return ctx.store.inTransaction(input.storeId, async (tx): Promise<CreateJobResult> => {
    const inserted = await tx.insertJob({
      id,
      storeId: input.storeId,
      accountId: input.accountId,
      kind: input.kind,
      request: input.request,
      baseThemeVersionId: base,
      uiLocale: input.uiLocale,
      createdAt: now,
    });
    if (!inserted) return { ok: false, reason: 'active_job_exists' };
    const job = await tx.job(id);
    if (job === undefined) throw new Error('a job just inserted is not there');
    const token = newJobToken(job.storeId, ctx.random);
    await tx.insertToken({
      id: ctx.newId(),
      jobId: id,
      tokenHash: hashJobToken(token),
      scopes: [...new Set(input.scopes)],
      createdAt: now,
      expiresAt: initialTokenExpiry(now),
    });
    return { ok: true, job, token };
  });
}
