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

/** The jobs a later job is told about: the last few that the checkers passed, so a second edit knows what the first one did. */
export const RECENT_JOBS = 5;
const MAX_REQUEST = 300;
const MAX_SUMMARY = 600;

/** The engine's own words, on one line and short: they go back into a prompt, so they cannot open a block of their own. */
function oneLine(text: string, max: number): string {
  const flat = text.replaceAll(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export async function recentJobsFor(deps: RunnerDeps, job: JobRecord): Promise<ContextPack['recentJobs']> {
  const found = await deps.jobs.recentSucceeded({ storeId: job.storeId, limit: RECENT_JOBS + 1 });
  return found
    .filter((one) => one.id !== job.id && one.summary !== undefined)
    .slice(0, RECENT_JOBS)
    .map((one) => ({ kind: one.kind, request: oneLine(one.request, MAX_REQUEST), summary: oneLine(one.summary ?? '', MAX_SUMMARY) }));
}

export async function contextPackFor(deps: RunnerDeps, job: JobRecord): Promise<ContextPack> {
  const events = await deps.jobs.events({ storeId: job.storeId, jobId: job.id });
  return {
    storeFacts: deps.facts === undefined ? '' : await deps.facts.factsFor(job),
    recentJobs: await recentJobsFor(deps, job),
    answers: answersOf(events),
  };
}
