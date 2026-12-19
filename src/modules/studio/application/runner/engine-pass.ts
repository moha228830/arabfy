// One stretch of engine work, with the retries the contract allows (spec 12.2,
// 12.4): a failure the engine calls retryable is run again while attempts
// remain; a stop is never retried. Progress the engine reports becomes events.
import { JOB_LIMITS } from '../../domain/job.ts';
import type { EngineOutcome } from '../../domain/engine.ts';
import { contextPackFor } from './context.ts';
import type { RunContext } from './run-state.ts';

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/** Engine runs this job may still start: the attempts of the contract, less the recoveries already used. */
export function triesLeft(attempt: number): number {
  return Math.max(1, JOB_LIMITS.maxAttempts - attempt);
}

export async function engineRun(ctx: RunContext, mode: 'build' | 'edit' | 'repair' | 'import', instructions: string): Promise<EngineOutcome> {
  const { deps } = ctx;
  const tries = triesLeft(ctx.job.attempt);
  let outcome: EngineOutcome | undefined;
  for (let i = 0; i < tries; i += 1) {
    if (ctx.signal.aborted) break;
    outcome = await deps.engine.run({
      jobId: ctx.jobId,
      workshop: ctx.workshop,
      themeRoot: deps.config.themeRoot,
      instructions,
      mode,
      context: await contextPackFor(deps, ctx.job),
      doors: ctx.doors,
      signal: ctx.signal,
      onEvent: (event) => {
        ctx.sink.push('step', event.kind === 'step' ? { text: event.text } : event.kind === 'tool' ? { tool: event.name } : { file: event.path });
      },
    });
    const again = outcome.kind === 'failed' && outcome.retryable && outcome.cause !== 'cancelled' && i < tries - 1;
    if (!again) break;
    deps.log(`runner.engine_retry job=${ctx.jobId} cause=${outcome.kind === 'failed' ? outcome.cause : ''}`);
    await sleep(deps.config.retryDelayMs, ctx.signal);
  }
  return outcome ?? { kind: 'failed', cause: 'cancelled', retryable: false, message: 'stopped before the engine started' };
}
