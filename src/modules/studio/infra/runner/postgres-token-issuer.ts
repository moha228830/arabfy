// The key a run's workshop shows the relay and the tool door (spec 12.6). The
// job's first token was shown once, to whoever created the job, and only its
// hash was kept; a worker that claims the job later cannot know it. So the run
// mints its own, with exactly the scopes the job was created with, no more.
// Like every job token it is revoked by the database when the job ends.
import { sql } from 'kysely';
import { systemClock, type Clock } from '../../../../kernel/clock.ts';
import type { Database } from '../../../../kernel/db/index.ts';
import { newId } from '../../../../kernel/ids.ts';
import { JOB_SCOPES, type JobScope } from '../../domain/usage.ts';
import type { JobRecord } from '../../application/jobs/ports.ts';
import { hashJobToken, newJobToken, resumedTokenExpiry } from '../../application/jobs/token.ts';
import type { JobTokenIssuer } from '../../application/runner/ports.ts';
import { randomBytes } from 'node:crypto';

export interface TokenIssuerDeps {
  readonly db: Pick<Database, 'withStore'>;
  readonly clock?: Clock;
  readonly random?: (size: number) => Uint8Array;
}

function scopeOf(value: string): JobScope | undefined {
  return JOB_SCOPES.find((scope) => scope === value);
}

export function createPostgresTokenIssuer(deps: TokenIssuerDeps): JobTokenIssuer {
  const clock = deps.clock ?? systemClock;
  const random = deps.random ?? randomBytes;
  return {
    issue: (job: JobRecord) =>
      deps.db.withStore(job.storeId, async (tx) => {
        const known = await sql<{ scope: string }>`
          SELECT DISTINCT unnest(scopes) AS scope FROM job_tokens WHERE store_id = ${job.storeId} AND job_id = ${job.id}`.execute(tx);
        const scopes = known.rows.map((row) => scopeOf(row.scope)).filter((scope): scope is JobScope => scope !== undefined);
        // A job that somehow has no token is asked for the narrowest useful scope, never a wider one.
        const granted = scopes.length > 0 ? scopes : ['theme'];
        const now = clock.now();
        const token = newJobToken(job.storeId, random);
        await sql`
          INSERT INTO job_tokens (store_id, id, job_id, token_hash, scopes, created_at, expires_at)
          VALUES (${job.storeId}, ${newId()}, ${job.id}, ${hashJobToken(token)}, ${granted}::text[], ${now}, ${resumedTokenExpiry(now, job.workMs)})`.execute(tx);
        return token;
      }),
  };
}
