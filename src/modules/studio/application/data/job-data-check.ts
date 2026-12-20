// The data check (spec 12.2): what a job made as drafts, judged. The catalog and
// the content module each say what stops one of their drafts being publishable
// (a product with no price, an entry that no longer fits its type); this joins the
// two answers into the one the runner records. Read only, and through the modules'
// own use cases: it counts and judges what the job's token made, and nothing else.
import type { CatalogService } from '../../../catalog/index.ts';
import type { ContentService } from '../../../content/index.ts';
import { aiReaderFor } from '../tools/ai-actor.ts';
import type { JobDataCheck } from '../runner/ports.ts';

export interface JobDataCheckDeps {
  readonly catalog: Pick<CatalogService, 'reviewJobDrafts'>;
  readonly content: Pick<ContentService, 'reviewJobDrafts'>;
}

export function createJobDataCheck(deps: JobDataCheckDeps): JobDataCheck {
  return {
    async inspect(job) {
      const reader = aiReaderFor({ id: job.jobId, storeId: job.storeId });
      const [catalog, content] = await Promise.all([deps.catalog.reviewJobDrafts(reader, job.jobId), deps.content.reviewJobDrafts(reader, job.jobId)]);
      return {
        drafts: catalog.products + catalog.collections + content.types + content.entries + content.pages,
        problems: [...catalog.problems, ...content.problems],
      };
    },
  };
}
