// A runner on a real database and a real workshop, with the tool door and the
// data check attached to the same database: what a job needs to make drafts and
// have them judged. The engine is the scripted one and calls the door itself,
// over HTTP, with the job's own token (the one the runner gave it).
import { createJobDataCheck } from '../../../src/modules/studio/application/data/job-data-check.ts';
import { createJobDraftCleaner } from '../../../src/modules/studio/application/data/job-draft-cleaner.ts';
import type { BuildEngine } from '../../../src/modules/studio/domain/engine.ts';
import type { StudioRunner } from '../../../src/modules/studio/infra/runner/create-runner.ts';
import { createRunnerKit, type KitOptions, type RunnerKit } from '../runner-kit.ts';
import { startDataDoor, type DataDoor } from './data-door.ts';
import type { ExtractRunner } from '../../../src/modules/studio/application/extract/index.ts';

export interface DataRun {
  readonly kit: RunnerKit;
  readonly door: DataDoor;
  /** A runner whose data check reads the same catalog and content the door writes. */
  runner(engine: BuildEngine): StudioRunner;
  close(): Promise<void>;
}

export async function createDataRun(options: KitOptions & { readonly extract?: ExtractRunner } = {}): Promise<DataRun> {
  const kit = await createRunnerKit(options);
  const door = await startDataDoor(kit.h.td, kit.h.clock, options.extract === undefined ? {} : { runner: options.extract });
  const data = createJobDataCheck({ catalog: door.catalog, content: door.content });
  // As the program wires it: a job that fails takes its untouched drafts with it.
  const cleaner = createJobDraftCleaner({ jobs: kit.jobs, catalog: door.catalog, content: door.content });
  return {
    kit,
    door,
    runner: (engine) => kit.runner(engine, { data, cleaner }),
    async close() {
      await door.close();
      await kit.close();
    },
  };
}
