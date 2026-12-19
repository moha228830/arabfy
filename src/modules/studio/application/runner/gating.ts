// What happens after the engine says it is done (spec 11.5, 12.2): pull the
// theme out of the workshop, save it as a version, run the full gate on it,
// record the check, and let the gate alone say whether the job is done. The
// only way to `succeeded` is the gate's pass, and a stop that got there first
// wins: the version stays a passed draft and nothing is published.
import { isInfrastructureFailure, type SavedVersion } from '../../../themes/index.ts';
import { pullTheme } from '../pull/pull-theme.ts';
import { problemsText } from './failure.ts';
import { alive, failRun, move, type LeasedState, type RunContext, type RunResult } from './run-state.ts';
import { sameFiles } from './seed.ts';

export type GateStep =
  | { readonly next: 'end'; readonly result: RunResult }
  /** The gate refused and repairs remain: the engine goes again, told what to fix. */
  | { readonly next: 'repair'; readonly instructions: string };

const MAX_IGNORED_SHOWN = 50;

/** The first stretch of a job that changed nothing is a failure; a repair that changed nothing is judged by the gate like any other. */
export async function gateWorkshop(ctx: RunContext, from: LeasedState): Promise<GateStep> {
  const { deps, storeId, jobId } = ctx;
  const pulled = await pullTheme(ctx.workshop, deps.config.themeRoot, deps.config.pull);
  alive(ctx);
  if (pulled.ignored.length > 0) {
    ctx.sink.push('step', { text: 'ignored files', ignored: pulled.ignored.slice(0, MAX_IGNORED_SHOWN).map((i) => ({ path: i.path, reason: i.reason })) });
  }
  if (from === 'running' && sameFiles(pulled.files, ctx.seed.files)) {
    return { next: 'end', result: await failRun(ctx, 'running', 'nothing_changed', 'the theme is the one the run started with') };
  }

  // The lease-checked move comes first: a worker that lost the job writes nothing, not even the note of what it produced.
  await move(ctx, { from, to: 'gating', reason: 'engine_done' });
  await deps.jobs.markProduced({ storeId, jobId, themeChanged: true });

  let saved: SavedVersion;
  try {
    saved = await deps.versions.save({
      storeId,
      ...(ctx.seed.versionId === undefined ? {} : { parentId: ctx.seed.versionId }),
      theme: { files: pulled.files, binaries: pulled.binaries, symlinks: pulled.symlinks, extraTemplates: pulled.extraTemplates },
    });
  } catch (error) {
    alive(ctx);
    return { next: 'end', result: await failRun(ctx, 'gating', 'engine_error', `the gate could not run: ${error instanceof Error ? error.message : String(error)}`) };
  }
  alive(ctx);

  const recorded = await deps.jobs.recordCheck({
    storeId,
    jobId,
    checker: 'theme_gate',
    passed: saved.status === 'passed',
    result: saved.result,
    themeVersionId: saved.versionId,
  });
  // The job left `gating` while the gate ran (a stop, a recovery): nothing here is this run's to finish.
  if (!recorded.ok) return { next: 'end', result: { outcome: 'stopped', why: recorded.reason === 'not_gating' ? 'cancelled' : 'lease_lost' } };

  if (saved.status === 'passed') {
    const done = await move(ctx, { from: 'gating', to: 'succeeded', reason: 'gate_passed', resultThemeVersionId: saved.versionId });
    if (!done.ok) return { next: 'end', result: await failRun(ctx, 'gating', 'engine_error', `the gate passed but the job could not be completed: ${done.reason}`) };
    return { next: 'end', result: { outcome: 'succeeded', versionId: saved.versionId, published: await publishFirst(ctx, saved.versionId) } };
  }

  // A gate that could not do its work says nothing about the theme: repairing would be asking the engine to fix the renderer.
  if (isInfrastructureFailure(saved.result)) {
    return { next: 'end', result: await failRun(ctx, 'gating', 'engine_error', 'the gate failed for a reason that is not the theme\'s') };
  }

  const repair = await move(ctx, { from: 'gating', to: 'repairing', reason: 'gate_failed_repairable' });
  if (repair.ok) return { next: 'repair', instructions: problemsText(saved.result) };
  if (repair.reason === 'repairs_exhausted') {
    ctx.sink.push('step', { text: 'design rejected', failure: 'design_rejected' });
    await move(ctx, { from: 'gating', to: 'failed', reason: 'gate_failed_final', failureReason: 'design_rejected' });
    return { next: 'end', result: { outcome: 'failed', failureReason: 'design_rejected' } };
  }
  return { next: 'end', result: await failRun(ctx, 'gating', 'engine_error', `the gate refused and the job could not move: ${repair.reason}`) };
}

/** A store's first build is published by itself (spec 12.2 rule 8); a store that has a theme keeps it until the merchant publishes. */
async function publishFirst(ctx: RunContext, versionId: string): Promise<boolean> {
  const { deps, storeId } = ctx;
  try {
    if ((await deps.versions.publishedId(storeId)) !== undefined) return false;
    const published = await deps.publisher.publish(storeId, versionId);
    if (!published.ok) deps.log(`runner.publish_refused job=${ctx.jobId} reason=${published.reason}`);
    return published.ok;
  } catch (error) {
    deps.log(`runner.publish_failed job=${ctx.jobId} ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
