// One run of one job, from the worker's claim to a state the database agrees
// with (spec 12.2). The flow, by the job's states:
//
//   running ──engine finished──▶ gating ──gate passed──▶ succeeded (+ publish on a first build)
//      │                           │
//      │ question                  └─gate refused──▶ repairing ──engine finished──▶ gating ...
//      ▼                                              (at most 2 repairs, then failed)
//   waiting_answer  (the workshop is closed; a later run goes on from the answer)
//
//   any engine failure ──▶ failed, with the reason the merchant can read
//   a stop, or a lost lease ──▶ nothing more is written
//
// The workshop is always killed, and the lease is kept by a heartbeat for as
// long as the run holds it.
import type { EngineDoors, EngineMode } from '../../domain/engine.ts';
import type { Workshop } from '../../domain/workshop.ts';
import type { JobRecord } from '../jobs/ports.ts';
import { needsReview, reviewPass } from './design-review.ts';
import { engineRun } from './engine-pass.ts';
import { failureReasonOf } from './failure.ts';
import { gateWorkshop, type GateEnding } from './gating.ts';
import { keepLease, Stopped } from './lease.ts';
import { startLivePreview, type LivePreview } from './live-preview.ts';
import type { RunnerConfig, RunnerDeps } from './ports.ts';
import { alive, createEventSink, dropDraftsOfEnded, failRun, move, type LeasedState, type RunContext, type RunResult } from './run-state.ts';
import { fillWorkshop, loadSeed } from './seed.ts';

export interface JobAddress {
  readonly storeId: string;
  readonly jobId: string;
}

export function doorsFor(config: Pick<RunnerConfig, 'ports' | 'paths' | 'modelId'>, workshop: Workshop, token: string): EngineDoors {
  const { ports, paths, modelId } = config;
  // A workshop on the public internet (E2B) says where the doors are; on a private network they are the platform's address and ports.
  if (workshop.doors !== undefined) return { relayUrl: workshop.doors.relayUrl, toolsUrl: workshop.doors.toolsUrl, token, modelId };
  return {
    relayUrl: `${workshop.platformAddress}:${String(ports.relay)}${paths.relay}`,
    toolsUrl: `${workshop.platformAddress}:${String(ports.tools)}${paths.tools}`,
    token,
    modelId,
  };
}

function questionText(question: { readonly text: string; readonly options: readonly string[] }): string {
  return question.options.length === 0 ? question.text : `${question.text}\n${question.options.map((o) => `- ${o}`).join('\n')}`;
}

/** What the engine says it did is kept with the job, for the next job's context pack. It is not a verdict. */
async function keepSummary(ctx: RunContext, summary: string): Promise<void> {
  await ctx.deps.jobs.setSummary({ storeId: ctx.storeId, jobId: ctx.jobId, owner: ctx.owner, summary }).catch((error: unknown) => {
    ctx.deps.log(`runner.summary_failed job=${ctx.jobId} ${error instanceof Error ? error.message : String(error)}`);
  });
}

/** The versions a preview address may name and still be shown the job's snapshot: the one the work started from and the draft head now. */
async function previewVersionsOf(deps: RunnerDeps, seedVersion: string | undefined, storeId: string): Promise<readonly string[]> {
  const head = await deps.drafts.head(storeId).catch(() => undefined);
  return [seedVersion, head?.versionId].filter((id): id is string => id !== undefined);
}

/** The engine's loop: work, gate, and on a refusal work again with the gate's problems. */
async function drive(ctx: RunContext, start: LeasedState): Promise<RunResult> {
  const { job } = ctx;
  let state = start;
  let mode: EngineMode = job.kind;
  let instructions = job.request;
  let reviewed = false;
  for (;;) {
    const outcome = await engineRun(ctx, mode, instructions);
    alive(ctx);
    if (outcome.kind === 'failed') {
      if (outcome.cause === 'cancelled') throw new Stopped('cancelled');
      const reason = failureReasonOf(outcome);
      if (reason !== 'budget_exhausted') return failRun(ctx, state, reason, `${outcome.cause}: ${outcome.message}`);
      // The cap stops the engine, not the work it already did: what is in the workshop is judged like a finished stretch,
      // and kept when the checks pass. Only a refusal, with nothing left to pay a repair, ends the job as the budget's.
      ctx.deps.log(`runner.cap_reached job=${ctx.jobId} judging what was made`);
      const salvaged = await gateWorkshop(ctx, state, 'budget');
      if (salvaged.next === 'end') return salvaged.result;
      throw new Error('the gate asked for a repair after the cost cap, which it never does');
    }
    if (outcome.kind === 'question') {
      if (state !== 'running') return failRun(ctx, state, 'engine_error', 'the engine asked a question while repairing');
      await ctx.sink.flush();
      const asked = await ctx.deps.jobs.ask({ storeId: ctx.storeId, jobId: ctx.jobId, owner: ctx.owner, text: questionText(outcome.question) });
      if (!asked.ok) throw new Stopped('lease_lost');
      return { outcome: 'asked' };
    }
    await keepSummary(ctx, outcome.summary);
    // A build or edit that changed the theme and has not looked at it is sent back once, then goes to the gate whatever came of it (spec 11.8).
    let ending: GateEnding = 'finished';
    if (!reviewed && state === 'running' && (await needsReview(ctx))) {
      reviewed = true;
      const review = await reviewPass(ctx);
      ending = review.ending;
      if (review.summary !== undefined) await keepSummary(ctx, review.summary);
    }
    const step = await gateWorkshop(ctx, state, ending);
    if (step.next === 'end') return step.result;
    state = 'repairing';
    mode = 'repair';
    instructions = `${job.request}\n\n${step.instructions}`;
  }
}

/** A job whose worker died while it was gating has lost the workshop with the theme in it: it goes back to work, as a repair would. */
async function resumeFrom(ctx: RunContext): Promise<LeasedState | RunResult> {
  if (ctx.job.state !== 'gating') return ctx.job.state === 'repairing' ? 'repairing' : 'running';
  const moved = await move(ctx, { from: 'gating', to: 'repairing', reason: 'gate_failed_repairable' });
  if (moved.ok) return 'repairing';
  return failRun(ctx, 'gating', 'engine_error', `a recovered gating job could not go back to work: ${moved.reason}`);
}

/** Something outside the job's own rules broke: the job ends honestly, if this worker still holds it. */
async function endAfterError(deps: RunnerDeps, address: JobAddress, signal: AbortSignal): Promise<RunResult> {
  if (signal.aborted) return { outcome: 'stopped', why: signal.reason instanceof Stopped ? signal.reason.why : 'lease_lost' };
  try {
    const now = await deps.jobs.getJob(address);
    if (now === undefined || now.leaseOwner !== deps.config.owner) return { outcome: 'stopped', why: 'lease_lost' };
    if (now.state !== 'running' && now.state !== 'repairing' && now.state !== 'gating') return { outcome: 'stopped', why: 'lease_lost' };
    const moved = await deps.jobs.transition({ ...address, from: now.state, to: 'failed', reason: 'fatal', owner: deps.config.owner, failureReason: 'engine_error' });
    if (!moved.ok) return { outcome: 'stopped', why: 'lease_lost' };
    await dropDraftsOfEnded(deps, address);
    return { outcome: 'failed', failureReason: 'engine_error' };
  } catch (error) {
    deps.log(`runner.fail_unrecorded job=${address.jobId} ${error instanceof Error ? error.message : String(error)}`);
    return { outcome: 'stopped', why: 'lease_lost' };
  }
}

/**
 * Runs a job this worker has claimed (state running, repairing or gating, leased to `deps.config.owner`).
 * Never throws for a job's own troubles: they end the job `failed`, or the run `stopped`.
 */
export async function runJob(address: JobAddress, deps: RunnerDeps): Promise<RunResult> {
  const { storeId, jobId } = address;
  const owner = deps.config.owner;
  const job: JobRecord | undefined = await deps.jobs.getJob({ storeId, jobId });
  const leased = job?.state === 'running' || job?.state === 'repairing' || job?.state === 'gating';
  if (job === undefined || !leased || job.leaseOwner !== owner) return { outcome: 'stopped', why: 'lease_lost' };

  const controller = new AbortController();
  const unregister = deps.active.register(jobId, controller);
  const lease = keepLease({
    jobs: deps.jobs,
    storeId,
    jobId,
    owner,
    intervalMs: deps.config.heartbeatMs,
    onLost: () => controller.abort(new Stopped('lease_lost')),
    log: deps.log,
  });
  let workshop: Workshop | undefined;
  let preview: LivePreview | undefined;
  try {
    workshop = await deps.workshops.create({ jobId, storeId, env: deps.config.workshopEnv });
    const seed = await loadSeed(deps, job);
    const ctx: RunContext = {
      deps,
      storeId,
      jobId,
      owner,
      signal: controller.signal,
      workshop,
      seed,
      saveBase: { current: seed.versionId },
      job,
      doors: doorsFor(deps.config, workshop, await deps.tokens.issue(job)),
      sink: createEventSink(deps, storeId, jobId, controller.signal),
    };
    alive(ctx);
    await fillWorkshop(workshop, deps.config.themeRoot, ctx.seed.files, ctx.seed.binaries);
    alive(ctx);
    const start = await resumeFrom(ctx);
    preview = deps.livePreview === undefined ? undefined : startLivePreview(ctx, deps.livePreview, await previewVersionsOf(deps, ctx.seed.versionId, storeId));
    return typeof start === 'string' ? await drive(ctx, start) : start;
  } catch (error) {
    if (error instanceof Stopped) return { outcome: 'stopped', why: error.why };
    deps.log(`runner.error job=${jobId} ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    return await endAfterError(deps, address, controller.signal);
  } finally {
    // Every way out of the run: the snapshot goes with it (spec 11.8).
    await preview?.stop();
    lease.stop();
    unregister();
    await workshop?.kill().catch((error: unknown) => deps.log(`runner.kill_failed job=${jobId} ${error instanceof Error ? error.message : String(error)}`));
  }
}
