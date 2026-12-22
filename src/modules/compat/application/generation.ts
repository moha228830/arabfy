// The loading state of a build, in the shape the page already draws (its «task progress» panel and,
// beside `status.busy`, its working band): four steps from the queue to the end, read off the job's
// state and events, never kept anywhere. The page shows it from the moment a build is queued until
// it ends, and a failed build keeps it so the merchant sees where it stopped.
import { languageOf, type JobWithEvents } from './job-view.ts';
import type { Language } from '../domain/step-words.ts';

type TaskState = 'passed' | 'running' | 'failed' | 'pending';

interface Task {
  readonly id: string;
  readonly title: string;
  readonly state: TaskState;
  readonly kind?: 'repair';
  readonly reason?: string;
}

export interface Generation {
  readonly run: { readonly id: string; readonly tasks: readonly Task[] };
  readonly summary: { readonly completed: number; readonly total: number };
}

const TITLES: Readonly<Record<string, Readonly<Record<Language, string>>>> = {
  start: { ar: 'يبدأ البناء', en: 'Starting the build' },
  build: { ar: 'يبني التصميم', en: 'Building the design' },
  edit: { ar: 'ينفّذ التعديل', en: 'Making the change' },
  check: { ar: 'يفحص التصميم', en: 'Checking the design' },
  done: { ar: 'يجهّز المعاينة', en: 'Preparing the preview' },
  repair: { ar: 'يصلح ما رفضه الفحص', en: 'Fixing what the check refused' },
  why: { ar: 'لم يجتز الفحص في المحاولة السابقة', en: 'It did not pass the check last time' },
};

/** How far along the four steps a job is: the index of the one running (4 means all done). */
function positionOf(entry: JobWithEvents): number {
  switch (entry.job.state) {
    case 'queued': return 0;
    case 'running': case 'waiting_answer': case 'repairing': return 1;
    case 'gating': return 2;
    case 'succeeded': return 4;
    case 'failed': case 'timed_out': case 'cancelled': return entry.events.some((event) => event.kind === 'gate_result') ? 2 : 1;
    default: return assertNever(entry.job.state);
  }
}

/** A state added to the job without a place here is a compile error, not a silent step. */
function assertNever(state: never): never {
  throw new Error(`a job state the task list does not know: ${String(state)}`);
}

/** The task list of the latest job while it works or after it failed; nothing for a job that ended well or was stopped. */
export function generationOf(entry: JobWithEvents | undefined): Generation | undefined {
  if (entry === undefined) return undefined;
  const { job } = entry;
  const failed = job.state === 'failed' || job.state === 'timed_out';
  const busy = ['queued', 'running', 'waiting_answer', 'gating', 'repairing'].includes(job.state);
  if (!busy && !failed) return undefined;
  const language = languageOf(job);
  const at = positionOf(entry);
  const steps = [
    { id: 'start', title: 'start' },
    { id: 'build', title: job.kind === 'edit' ? 'edit' : 'build' },
    { id: 'check', title: 'check' },
    { id: 'done', title: 'done' },
  ] as const;
  const tasks: Task[] = steps.map((step, index) => ({
    id: step.id,
    title: TITLES[step.title]?.[language] ?? '',
    state: index < at ? 'passed' : index === at ? (failed ? 'failed' : 'running') : 'pending',
  }));
  if (job.state === 'repairing') {
    tasks.splice(2, 0, { id: 'repair', title: TITLES['repair']?.[language] ?? '', state: 'running', kind: 'repair', reason: TITLES['why']?.[language] ?? '' });
    const build = tasks[1];
    if (build !== undefined) tasks[1] = { ...build, state: 'passed' };
  }
  return { run: { id: job.id, tasks }, summary: { completed: tasks.filter((task) => task.state === 'passed').length, total: tasks.length } };
}
