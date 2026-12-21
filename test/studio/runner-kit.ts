// Shared set-up for the runner tests (spec 12.2): the real jobs service on a
// real Postgres, a real Docker workshop (the provider's own), the real theme
// gate (b1 to b6 and b9 to b11 on the real renderer and the store's data) and the
// real theme versions and publisher. The two things that are not real, and
// why: the build engine is the scripted one (the real model has its own tests,
// BLD-1 and BLD-13), and b7 and b8 are answered by a browser stand-in that
// reports "no findings", because Chromium lives in the `browser` compose
// service and the workshop network only in `dev`; the browser half of the gate
// is proved in test/themes/gate-*.browser.test.ts.
import { randomBytes } from 'node:crypto';
import type { Jobs } from '../../src/modules/studio/application/jobs/service.ts';
import type { JobRecord } from '../../src/modules/studio/application/jobs/ports.ts';
import { createAbortRegistry, type AbortRegistry } from '../../src/modules/studio/application/relay/index.ts';
import type { BuildEngine } from '../../src/modules/studio/domain/engine.ts';
import type { JobScope } from '../../src/modules/studio/domain/usage.ts';

import { createDockerApi } from '../../src/modules/studio/infra/workshop/docker-api.ts';
import { createDockerWorkshopProvider, type DockerWorkshopProvider } from '../../src/modules/studio/infra/workshop/provider.ts';
import { createStudioRunner, type StudioRunner, type StudioRunnerConfig } from '../../src/modules/studio/infra/runner/create-runner.ts';
import { createGateRecheck } from '../../src/modules/themes/application/gate/recheck.ts';
import { loadStoredTheme } from '../../src/modules/themes/application/stored-theme.ts';
import { createWorkingDraft, type WorkingDraft } from '../../src/modules/themes/application/working-draft.ts';
import { createThemeVersions, type ThemeVersions } from '../../src/modules/themes/application/save-version.ts';
import type { BrowserChecks, GateDeps, GateInput, GateOptions } from '../../src/modules/themes/application/gate/types.ts';
import { createPostgresThemeVersions } from '../../src/modules/themes/infra/data/postgres-theme-versions.ts';
import { createPostgresPublishStore } from '../../src/modules/themes/infra/postgres-publish-store.ts';
import { createGateDeps, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import type { GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import { seedStore } from '../themes/db-seed.ts';
import { WORKSHOP_IMAGE } from '../support/real-engine-rig.ts';
import { createHarness, startJob, type Harness } from './jobs-kit.ts';
import { fileURLToPath } from 'node:url';

export const BASE_THEME_DIR = fileURLToPath(new URL('../../themes/base/', import.meta.url));
export const OWNER = 'runner-test';

/** The browser stand-in: it ran, and found nothing. See the top of this file for why. */
export const QUIET_BROWSER: BrowserChecks = {
  run: () => Promise.resolve({ available: true, findings: [], pagesChecked: 0 }),
};

export interface RunnerKit {
  readonly h: Harness;
  readonly jobs: Jobs;
  readonly versions: ThemeVersions;
  /** The store's working draft over the same versions, the same gate and the real publish tables. */
  readonly drafts: WorkingDraft;
  readonly provider: DockerWorkshopProvider;
  readonly aborts: AbortRegistry;
  /** Every gate call, in order, with what it answered. */
  readonly gated: { readonly input: GateInput; readonly result: GateResult }[];
  /** A hook run while the gate is working, before its answer is returned. */
  gateHook: (() => Promise<void>) | undefined;
  readonly logs: string[];
  runner(engine: BuildEngine, over?: Partial<StudioRunnerConfig>): StudioRunner;
  /** A store with a profile, so the gate can check the theme against its data. */
  store(name: string): Promise<string>;
  /** A queued job, claimed by the runner's owner. */
  claimed(storeId: string, request?: string, kind?: 'build' | 'edit' | 'import', scopes?: readonly JobScope[]): Promise<{ readonly job: JobRecord; readonly token: string }>;
  close(): Promise<void>;
}


export interface KitOptions {
  /** The browser behind b7 and b8. Default: the stand-in. A real run (BLD-1, BLD-13) passes the real one. */
  readonly browser?: BrowserChecks;
  /** The gate's own limits; the default relaxes the speed check for a busy machine. */
  readonly gateOptions?: Partial<GateOptions>;
}

export async function createRunnerKit(options: KitOptions = {}): Promise<RunnerKit> {
  const h = await createHarness();
  const previousDatabase = process.env['PGDATABASE'];
  // The render workers read the store's data through the program's own settings: point them at this test's database.
  process.env['PGDATABASE'] = h.td.name;
  const renderer: RenderPool = createRenderPool({ size: 2 });
  const owner = `test-runner-${randomBytes(4).toString('hex')}`;
  const provider = createDockerWorkshopProvider({ image: WORKSHOP_IMAGE, owner }, createDockerApi({ socketPath: '/var/run/docker.sock' }));
  // b11 is a speed check; a busy test machine must not decide a test about orchestration.
  const gateDeps: GateDeps = createGateDeps({ renderer, browser: options.browser ?? QUIET_BROWSER, options: options.gateOptions ?? { pageRenderMs: 5000 } });
  const store = createPostgresThemeVersions(h.td.db);
  const gated: RunnerKit['gated'] = [];
  const versions = createThemeVersions({
    store,
    gate: async (input) => {
      const result = await runGate(input, gateDeps);
      gated.push({ input, result });
      await kit.gateHook?.();
      return result;
    },
  });
  const drafts = createWorkingDraft({
    versions,
    store: createPostgresPublishStore(h.td.db),
    recheck: createGateRecheck({ gate: gateDeps, loadTheme: (storeId, versionId) => loadStoredTheme(store, storeId, versionId) }),
  });
  const kit: RunnerKit = {
    h,
    jobs: h.jobs,
    provider,
    aborts: createAbortRegistry(),
    gated,
    gateHook: undefined,
    logs: [],
    versions,
    drafts,
    runner(engine, over = {}) {
      return createStudioRunner({
        db: h.td.db,
        jobs: h.jobs,
        clock: h.clock,
        workshops: provider,
        engine,
        versions: kit.versions,
        drafts: kit.drafts,
        baseThemeDir: BASE_THEME_DIR,
        modelId: 'test/pinned-model',
        ports: { relay: 8080, tools: 8081 },
        owner: OWNER,
        heartbeatMs: 100,
        retryDelayMs: 0,
        abortRelay: (jobId) => kit.aborts.abortJob(jobId),
        log: (line) => kit.logs.push(line),
        ...over,
      });
    },
    store: async (name) => (await seedStore(h.td, `${name}-${randomBytes(3).toString('hex')}`)).id,
    async claimed(storeId, request = 'متجر لبيع القهوة', kind = 'build', scopes) {
      const { job, token } = await startJob(h, storeId, { request, kind, ...(scopes === undefined ? {} : { scopes: [...scopes] }) });
      const taken = await h.jobs.claimJob({ storeId, jobId: job.id, owner: OWNER });
      if (taken === undefined) throw new Error('the job could not be claimed');
      return { job: taken, token };
    },
    async close() {
      await provider.sweep();
      await renderer.close();
      if (previousDatabase === undefined) delete process.env['PGDATABASE'];
      else process.env['PGDATABASE'] = previousDatabase;
      await h.td.drop();
    },
  };
  return kit;
}

