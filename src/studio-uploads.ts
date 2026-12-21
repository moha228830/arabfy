// The merchant's attached files, composed (spec 12.1, 12.5): the durable shelf and the source
// read_upload reads, both over migration 0023, the no-network extraction workshop that turns a
// PDF or an Office file into text, and the per-store tier choice. main.ts builds this once and
// hands the pieces to the studio runtime (`attachments`, `tierChoices`) and to the tool door
// (`data.uploads`), so the only road from a merchant's file to the model is read_upload, for the
// job the file was given to.
import type { Clock } from './kernel/clock.ts';
import type { Database } from './kernel/db/index.ts';
import type { TierChoices } from './modules/compat/index.ts';
import { createPostgresTierChoices } from './modules/compat/infra/postgres-tier-choices.ts';
import type { AttachmentShelf } from './modules/studio/index.ts';
import { DEFAULT_EXTRACT_LIMITS, type ExtractDeps, type ExtractRunner } from './modules/studio/application/extract/index.ts';
import { createUploadReader, type UploadReader, type UploadSource } from './modules/studio/application/tools/index.ts';
import { createPostgresAttachments } from './modules/studio/infra/attachments/postgres-attachments.ts';
import { createExtractWorkshopFactory, createWorkshopExtractRunner, type ExtractWorkshopFactory } from './modules/studio/infra/extract/index.ts';

export interface StudioUploadsInput {
  readonly db: Pick<Database, 'withStore'>;
  readonly clock: Clock;
  /** The extraction image (docker/extract). Default: ARABFY_EXTRACT_IMAGE, then `arabfy-extract:dev`. */
  readonly extractImage?: string;
  /** The deployed extraction workshop (E2B). Absent: the local Docker one. */
  readonly extractFactory?: ExtractWorkshopFactory | undefined;
  /** A stand-in for the workshop, for a test. Refused when NODE_ENV is production. */
  readonly runner?: ExtractRunner;
}

export interface StudioUploads {
  /** The page's attach button: `studio.attachments` of the studio runtime. */
  readonly attachments: AttachmentShelf;
  /** What read_upload lists and opens: the job's own files, in the job's own store. */
  readonly source: UploadSource;
  /** The extraction, with its limits and the runner that works in the workshop. */
  readonly extract: ExtractDeps;
  /** `data.uploads` of the tool door. */
  readonly reader: UploadReader;
  /** `studio.tierChoices` of the studio runtime. */
  readonly tierChoices: TierChoices;
  /** Removes a store's unattached files older than a day. Nothing calls it yet. */
  sweep(storeId: string): Promise<number>;
  /** The janitor of the extraction workshops: removes any a crashed run left behind. Returns how many. */
  sweepWorkshops(): Promise<number>;
}

function workshopOf(factory: ExtractWorkshopFactory | undefined): ExtractWorkshopFactory {
  if (factory === undefined) throw new Error('no extraction workshop was built');
  return factory;
}

export function createStudioUploads(input: StudioUploadsInput): StudioUploads {
  if (input.runner !== undefined && process.env['NODE_ENV'] === 'production') throw new Error('a stand-in extraction workshop is not allowed in production');
  const stored = createPostgresAttachments(input.db, input.clock);
  const image = input.extractImage ?? process.env['ARABFY_EXTRACT_IMAGE'] ?? 'arabfy-extract:dev';
  const workshops = input.runner === undefined ? (input.extractFactory ?? createExtractWorkshopFactory({ image })) : undefined;
  const runner: ExtractRunner = input.runner ?? createWorkshopExtractRunner(() => workshopOf(workshops).create());
  const extract: ExtractDeps = { limits: DEFAULT_EXTRACT_LIMITS, runner };
  return {
    attachments: stored,
    source: stored.uploads,
    extract,
    reader: createUploadReader({ source: stored.uploads, extract }),
    tierChoices: createPostgresTierChoices(input.db, input.clock),
    sweep: (storeId) => stored.sweep(storeId),
    sweepWorkshops: () => (workshops === undefined ? Promise.resolve(0) : workshops.sweep()),
  };
}
