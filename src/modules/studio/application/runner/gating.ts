// What happens after the engine says it is done (spec 11.5, 12.2): pull the
// theme out of the workshop, look at what the job made as data, and judge each
// thing with the checker that fits it. A theme that changed is saved as a version
// and goes through the full gate; drafts the job made go through the data check; a
// job that made both needs both. Every verdict is recorded, and the only way to
// `succeeded` is every needed checker's pass: nothing the model says counts. A stop
// that got there first wins: a version the gate passed stays a draft, unpublished.
import { clipSummary, isInfrastructureFailure, type GateResult } from '../../../themes/index.ts';
import { pullTheme } from '../pull/pull-theme.ts';
import { dataProblemsText, problemsText } from './failure.ts';
import type { DataProblem } from './ports.ts';
import { alive, failRun, move, type LeasedState, type RunContext, type RunResult } from './run-state.ts';
import { sameBinaries, sameFiles } from './seed.ts';

export type GateStep =
  | { readonly next: 'end'; readonly result: RunResult }
  /** A checker refused and repairs remain: the engine goes again, told what to fix. */
  | { readonly next: 'repair'; readonly instructions: string };

const MAX_IGNORED_SHOWN = 50;
const MAX_PROBLEMS_RECORDED = 100;

type Recorded = { readonly ok: boolean; readonly reason?: string };

/** The job left `gating` while a checker ran (a stop, a recovery): nothing here is this run's to finish. */
function stoppedBy(recorded: Recorded): GateStep {
  return { next: 'end', result: { outcome: 'stopped', why: recorded.reason === 'not_gating' ? 'cancelled' : 'lease_lost' } };
}

/**
 * How the engine's stretch ended. `budget`: the cost cap stopped it, so what it already wrote is still judged and
 * kept when it passes, but a refusal cannot be repaired (there is nothing left to pay a repair with) and ends the job
 * as the budget's, as does a stretch that changed nothing.
 */
export type GateEnding = 'finished' | 'budget';

/** The first stretch of a job that changed nothing is a failure; a repair that changed nothing is judged by the checkers like any other. */
export async function gateWorkshop(ctx: RunContext, from: LeasedState, ending: GateEnding = 'finished'): Promise<GateStep> {
  const { deps, storeId, jobId } = ctx;
  const pulled = await pullTheme(ctx.workshop, deps.config.themeRoot, deps.config.pull);
  alive(ctx);
  if (pulled.ignored.length > 0) {
    ctx.sink.push('step', { text: 'ignored files', ignored: pulled.ignored.slice(0, MAX_IGNORED_SHOWN).map((i) => ({ path: i.path, reason: i.reason })) });
  }
  const themeChanged = !sameFiles(pulled.files, ctx.seed.files) || !sameBinaries(pulled.binaryContents, ctx.seed.binaries);
  const inspected = deps.data === undefined ? undefined : await deps.data.inspect({ storeId, jobId });
  alive(ctx);
  const dataChanged = inspected !== undefined && inspected.drafts > 0;
  if (from === 'running' && !themeChanged && !dataChanged) {
    if (ending === 'budget') return { next: 'end', result: await failRun(ctx, 'running', 'budget_exhausted', 'the cost cap was reached before the job changed anything') };
    return { next: 'end', result: await failRun(ctx, 'running', 'nothing_changed', 'the job made no theme change and no draft') };
  }

  // The lease-checked move comes first: a worker that lost the job writes nothing, not even the note of what it produced.
  await move(ctx, { from, to: 'gating', reason: 'engine_done' });
  const marked = await deps.jobs.markProduced({ storeId, jobId, themeChanged, dataChanged });
  // The flags only go up: a repair that put the theme back as it was still has a theme to judge.
  const judgeTheme = marked?.themeChanged ?? themeChanged;
  const judgeData = marked?.dataChanged ?? dataChanged;

  let dataProblems: readonly DataProblem[] = [];
  if (judgeData && inspected !== undefined) {
    dataProblems = inspected.problems;
    const passed = dataProblems.length === 0;
    const result = { passed, drafts: inspected.drafts, problems: dataProblems.slice(0, MAX_PROBLEMS_RECORDED) };
    const recorded = await deps.jobs.recordCheck({ storeId, jobId, checker: 'data_check', passed, result });
    if (!recorded.ok) return stoppedBy(recorded);
  }

  let saved: { readonly versionId: string; readonly status: 'passed' | 'failed'; readonly result: GateResult } | undefined;
  if (judgeTheme) {
    try {
      // On top of the head the job started from (or its own last passed version): if somebody moved the head meanwhile,
      // nothing is overwritten (spec 11.4.1). The version is then kept in the history, and the job says it could not finish.
      const attempt = await deps.drafts.saveOnto(
        storeId,
        ctx.saveBase.current,
        { files: pulled.files, binaries: pulled.binaries, binaryContents: pulled.binaryContents, symlinks: pulled.symlinks, extraTemplates: pulled.extraTemplates },
        { source: 'ai', actorKind: 'ai_job', actorId: jobId, summary: clipSummary(ctx.job.request.split('\n\n')[0]) },
      );
      alive(ctx);
      if (!attempt.ok) return { next: 'end', result: await failRun(ctx, 'gating', 'draft_moved', `the working draft moved while the build ran (draft_moved); the build's version ${attempt.orphanId ?? '-'} is in the history`) };
      saved = { versionId: attempt.versionId, status: attempt.status, result: attempt.result };
      if (saved.status === 'passed') ctx.saveBase.current = saved.versionId;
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
    if (!recorded.ok) return stoppedBy(recorded);
    // The platform's own word on why a round was refused, for the merchant's chat (the problems carry no file names).
    if (saved.status !== 'passed') ctx.sink.push('step', { text: 'gate refused', gate: { reasons: gateReasons(saved.result) } });
    // A gate that could not do its work says nothing about the theme: repairing would be asking the engine to fix the renderer.
    if (saved.status !== 'passed' && isInfrastructureFailure(saved.result)) {
      return { next: 'end', result: await failRun(ctx, 'gating', 'engine_error', "the gate failed for a reason that is not the theme's") };
    }
  }

  if ((saved === undefined || saved.status === 'passed') && dataProblems.length === 0) {
    const done = await move(ctx, { from: 'gating', to: 'succeeded', reason: 'gate_passed', ...(saved === undefined ? {} : { resultThemeVersionId: saved.versionId }) });
    if (!done.ok) return { next: 'end', result: await failRun(ctx, 'gating', 'engine_error', `the checks passed but the job could not be completed: ${done.reason}`) };
    if (saved === undefined) return { next: 'end', result: { outcome: 'succeeded_data', drafts: inspected?.drafts ?? 0 } };
    return { next: 'end', result: { outcome: 'succeeded', versionId: saved.versionId, published: await publishFirst(ctx, saved.versionId) } };
  }

  if (ending === 'budget') return { next: 'end', result: await failRun(ctx, 'gating', 'budget_exhausted', 'the cost cap was reached and the checks refused what was made; no repair is left to pay for') };
  const repair = await move(ctx, { from: 'gating', to: 'repairing', reason: 'gate_failed_repairable' });
  if (repair.ok) {
    const parts = [...(saved !== undefined && saved.status !== 'passed' ? [problemsText(saved.result)] : []), ...(dataProblems.length > 0 ? [dataProblemsText(dataProblems)] : [])];
    return { next: 'repair', instructions: parts.join('\n\n') };
  }
  if (repair.reason === 'repairs_exhausted') {
    ctx.sink.push('step', { text: 'design rejected', failure: 'design_rejected' });
    await move(ctx, { from: 'gating', to: 'failed', reason: 'gate_failed_final', failureReason: 'design_rejected' });
    return { next: 'end', result: { outcome: 'failed', failureReason: 'design_rejected' } };
  }
  return { next: 'end', result: await failRun(ctx, 'gating', 'engine_error', `the checks refused and the job could not move: ${repair.reason}`) };
}

/** The refused checks' problems, in both languages, for the merchant to read. */
function gateReasons(result: GateResult): readonly { readonly ar: string; readonly en: string }[] {
  return result.checks.filter((check) => check.outcome === 'fail').flatMap((check) => check.problems.map((p) => ({ ar: p.message.ar, en: p.message.en }))).slice(0, 3);
}

/** A store's first build is published by itself (spec 12.2 rule 8); a store that has a theme keeps it until the merchant publishes. */
async function publishFirst(ctx: RunContext, versionId: string): Promise<boolean> {
  const { deps, storeId } = ctx;
  try {
    if ((await deps.drafts.head(storeId))?.publishedId !== undefined) return false;
    const published = await deps.drafts.publish(storeId, versionId);
    if (!published.ok) deps.log(`runner.publish_refused job=${ctx.jobId} reason=${published.reason}`);
    return published.ok;
  } catch (error) {
    deps.log(`runner.publish_failed job=${ctx.jobId} ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
