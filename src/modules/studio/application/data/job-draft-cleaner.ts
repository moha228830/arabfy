// The clean-up of a job that ended badly (spec 12.2): the drafts it made as data go, except the ones a person has
// touched. The catalog and the content module each decide that for their own rows and remove them, through their
// own use cases, as the job itself (an `ai_job` actor holding the two write scopes); this joins their two answers
// into the one count the runner logs. It acts only when the job is `failed` or `cancelled`: a job still running,
// or one that succeeded, keeps every draft.
import type { CatalogService } from '../../../catalog/index.ts';
import type { ContentService } from '../../../content/index.ts';
import type { Jobs } from '../jobs/service.ts';
import type { JobDraftCleaner } from '../runner/ports.ts';
import { aiCleanerFor } from '../tools/ai-actor.ts';

export interface JobDraftCleanerDeps {
  readonly jobs: Pick<Jobs, 'getJob'>;
  readonly catalog: Pick<CatalogService, 'dropJobDrafts'>;
  readonly content: Pick<ContentService, 'dropJobDrafts'>;
}

export function createJobDraftCleaner(deps: JobDraftCleanerDeps): JobDraftCleaner {
  return {
    async dropUntouched(job) {
      const record = await deps.jobs.getJob(job);
      if (record === undefined || (record.state !== 'failed' && record.state !== 'cancelled')) return undefined;
      const actor = aiCleanerFor({ id: job.jobId, storeId: job.storeId });
      // Both are tried even when the first throws, so one module's trouble does not leave the other's drafts behind.
      const [catalog, content] = await Promise.allSettled([deps.catalog.dropJobDrafts(actor, job.jobId), deps.content.dropJobDrafts(actor, job.jobId)]);
      if (catalog.status === 'rejected') throw catalog.reason;
      if (content.status === 'rejected') throw content.reason;
      const byKind = {
        products: { removed: catalog.value.removed.products, kept: catalog.value.kept.products },
        collections: { removed: catalog.value.removed.collections, kept: catalog.value.kept.collections },
        types: { removed: content.value.removed.types, kept: content.value.kept.types },
        entries: { removed: content.value.removed.entries, kept: content.value.kept.entries },
        pages: { removed: content.value.removed.pages, kept: content.value.kept.pages },
      };
      const all = Object.values(byKind);
      return { removed: all.reduce((n, k) => n + k.removed, 0), kept: all.reduce((n, k) => n + k.kept, 0), byKind };
    },
  };
}
