// What one stretch of engine work starts from (spec 12.2 rule 9): the store's
// facts, the questions already answered, and nothing the workshop remembers.
import type { ContextPack } from '../../domain/engine.ts';
import type { JobEventRecord, JobRecord } from '../jobs/ports.ts';
import type { RunnerDeps } from './ports.ts';

function textOf(event: JobEventRecord): string {
  const text = event.payload['text'];
  return typeof text === 'string' ? text : '';
}

/** Questions asked and answered, in order. A question still waiting has no answer yet and is left out. */
export function answersOf(events: readonly JobEventRecord[]): ContextPack['answers'] {
  const out: { question: string; answer: string }[] = [];
  let pending: string | undefined;
  for (const event of events) {
    if (event.kind === 'question') pending = textOf(event);
    else if (event.kind === 'answer' && pending !== undefined) {
      out.push({ question: pending, answer: textOf(event) });
      pending = undefined;
    }
  }
  return out;
}

export async function contextPackFor(deps: RunnerDeps, job: JobRecord): Promise<ContextPack> {
  const events = await deps.jobs.events({ storeId: job.storeId, jobId: job.id });
  return {
    storeFacts: deps.facts === undefined ? '' : await deps.facts.factsFor(job),
    recentJobs: [],
    answers: answersOf(events),
  };
}
