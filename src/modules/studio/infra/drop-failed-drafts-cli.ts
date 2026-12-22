// A one-off for jobs that failed before failed jobs cleaned up after themselves (spec 12.2):
// `node src/modules/studio/infra/drop-failed-drafts-cli.ts --job <uuid>`, run on the server with the application's
// database settings (the same PG* variables and role password the program itself uses). It acts only on a job
// whose state is `failed`, applies exactly the rule a failing job applies to itself (the catalog and content
// use cases decide, as the job, which of its drafts no person has touched), and prints counts and nothing else:
// no title, no id, no secret. This file builds modules' infrastructure into a program, so it is a composition root.
import { sql } from 'kysely';
import { createCatalogService } from '../../catalog/index.ts';
import { createPostgresCatalog } from '../../catalog/infra/postgres-catalog.ts';
import { createContentService } from '../../content/index.ts';
import { createPostgresContent } from '../../content/infra/postgres-content.ts';
import { createDatabase, type Database } from '../../../kernel/db/index.ts';
import { systemClock } from '../../../kernel/clock.ts';
import { createJobDraftCleaner } from '../application/data/job-draft-cleaner.ts';
import { createJobs } from '../application/jobs/service.ts';
import type { DraftsDropped } from '../application/runner/ports.ts';
import { createPostgresJobStore } from './jobs/postgres-job-store.ts';

export type DropOutcome =
  | { readonly kind: 'unknown_job' }
  | { readonly kind: 'not_failed'; readonly state: string }
  | { readonly kind: 'done'; readonly dropped: DraftsDropped };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The job's untouched drafts, taken away, when (and only when) the job is `failed`. */
export async function dropFailedDrafts(db: Database, jobId: string): Promise<DropOutcome> {
  const id = jobId.toLowerCase();
  if (!UUID.test(id)) return { kind: 'unknown_job' };
  // The job's store is found with the platform role, which may read the job table; everything after runs as the store.
  const found = await db.withPlatform((tx) => sql<{ store_id: string }>`SELECT store_id FROM build_jobs WHERE id = ${id}::uuid`.execute(tx));
  const storeId = found.rows[0]?.store_id;
  if (storeId === undefined) return { kind: 'unknown_job' };
  const jobs = createJobs({ store: createPostgresJobStore(db), clock: systemClock });
  const job = await jobs.getJob({ storeId, jobId: id });
  if (job === undefined) return { kind: 'unknown_job' };
  if (job.state !== 'failed') return { kind: 'not_failed', state: job.state };
  const catalog = createCatalogService({ repository: createPostgresCatalog(db, systemClock), media: { lookup: () => Promise.resolve({ kind: 'none' }) }, clock: systemClock });
  const content = createContentService({
    repository: createPostgresContent(db),
    mailer: { send: () => Promise.resolve() },
    stores: { resolve: () => Promise.resolve(undefined) },
    clock: systemClock,
  });
  const dropped = await createJobDraftCleaner({ jobs, catalog, content }).dropUntouched({ storeId, jobId: id });
  if (dropped === undefined) return { kind: 'not_failed', state: job.state };
  return { kind: 'done', dropped };
}

/** The one line a person reads: counts only. */
export function reportOf(outcome: DropOutcome): string {
  if (outcome.kind === 'unknown_job') return 'no such job';
  if (outcome.kind === 'not_failed') return `refused: the job is ${outcome.state}, not failed; nothing was changed`;
  const parts = Object.entries(outcome.dropped.byKind).map(([kind, n]) => `${kind} removed=${String(n.removed)} kept=${String(n.kept)}`);
  return `removed=${String(outcome.dropped.removed)} kept=${String(outcome.dropped.kept)} (${parts.join(', ')})`;
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').slice(-1)[0] ?? '')) {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const at = args.indexOf('--job');
  const jobId = at === -1 ? undefined : args[at + 1];
  if (jobId === undefined || jobId.startsWith('--')) {
    process.stderr.write('usage: node src/modules/studio/infra/drop-failed-drafts-cli.ts --job <job uuid>\n');
    process.exit(2);
  }
  const db = createDatabase();
  try {
    const outcome = await dropFailedDrafts(db, jobId);
    process.stdout.write(`${reportOf(outcome)}\n`);
    process.exitCode = outcome.kind === 'done' ? 0 : 1;
  } finally {
    await db.close();
  }
}
