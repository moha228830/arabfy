// What the editor shows of a store's building, computed from ONE source: the job rows and the
// job's own events (spec 13.3, 12.2 rule 7). No state is kept for the page: the transcript, the
// question, the verdict and the stop note are all read off the same records on every call.
import { ATTACHMENTS_MARK, merchantMessage, type JobEventRecord, type JobRecord } from '../../studio/index.ts';
import * as words from '../domain/studio-messages.ts';

export interface ViewMessage {
  readonly role: 'user' | 'assistant' | 'tool';
  readonly text: string;
  readonly createdAt: number;
  readonly kind?: 'version';
  readonly tool?: string;
}

export interface Verdict {
  readonly kind: 'building' | 'waiting' | 'build-failed' | 'edit-failed' | 'unbuilt' | 'ready';
  readonly label: string;
  readonly tone: '' | 'live' | 'busy' | 'fail' | 'warn';
}

export interface QuestionView {
  readonly ask: string;
  readonly header: string;
  readonly options: readonly { readonly label: string; readonly outcome: string }[];
}

/** A job with its events, oldest first. */
export interface JobWithEvents {
  readonly job: JobRecord;
  readonly events: readonly JobEventRecord[];
}

const WORKING = new Set(['queued', 'running', 'gating', 'repairing']);

export const isBusy = (job: JobRecord | undefined): boolean => job !== undefined && (WORKING.has(job.state) || job.state === 'waiting_answer');

/** What the merchant wrote, without the text of the files attached to it. */
export function requestOf(job: JobRecord): string {
  const at = job.request.indexOf(`\n\n${ATTACHMENTS_MARK}`);
  return (at === -1 ? job.request : job.request.slice(0, at)).trim();
}

function textOf(payload: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** The progress rows of the engine: what it said, which tool it used, which file it wrote. Notes of the platform are not shown. */
function stepOf(event: JobEventRecord): Omit<ViewMessage, 'createdAt'> | undefined {
  const { payload } = event;
  if (payload['ignored'] !== undefined || payload['failure'] !== undefined) return undefined;
  const file = textOf(payload, 'file');
  if (file !== undefined) return { role: 'tool', tool: 'write', text: words.writingFile(file) };
  const tool = textOf(payload, 'tool');
  if (tool !== undefined) return { role: 'tool', tool, text: words.usingTool(tool) };
  const text = textOf(payload, 'text');
  return text === undefined ? undefined : { role: 'assistant', text };
}

/** A question as the engine wrote it into the event: its words, then one `- option` line each. */
export function parseQuestion(text: string): QuestionView {
  const lines = text.split('\n');
  const options = lines.filter((line) => line.startsWith('- ')).map((line) => ({ label: line.slice(2).trim(), outcome: '' }));
  const ask = lines.filter((line) => !line.startsWith('- ')).join('\n').trim();
  return { ask, header: words.QUESTION_HEADER, options };
}

/** The question the engine is waiting on: the last one asked, while the job still waits. */
export function openQuestion(entry: JobWithEvents | undefined): QuestionView | undefined {
  if (entry === undefined || entry.job.state !== 'waiting_answer') return undefined;
  const asked = entry.events.findLast((event) => event.kind === 'question');
  const text = asked === undefined ? undefined : textOf(asked.payload, 'text');
  return text === undefined ? undefined : parseQuestion(text);
}

/** One job's part of the transcript: his words, the engine's steps, his answers, and how it ended. */
export function messagesOf({ job, events }: JobWithEvents, versionLabel: string | undefined): ViewMessage[] {
  const out: ViewMessage[] = [{ role: 'user', text: requestOf(job), createdAt: job.createdAt.getTime() }];
  for (const event of events) {
    const at = event.createdAt.getTime();
    if (event.kind === 'step') {
      const step = stepOf(event);
      if (step !== undefined) out.push({ ...step, createdAt: at });
    } else if (event.kind === 'question') {
      const text = textOf(event.payload, 'text');
      if (text !== undefined) out.push({ role: 'assistant', text: parseQuestion(text).ask, createdAt: at });
    } else if (event.kind === 'answer') {
      const text = textOf(event.payload, 'text');
      if (text !== undefined) out.push({ role: 'user', text, createdAt: at });
    }
  }
  const ended = job.stateSince.getTime();
  if (job.state === 'succeeded' && versionLabel !== undefined) out.push({ role: 'assistant', kind: 'version', text: versionLabel, createdAt: ended });
  if ((job.state === 'failed' || job.state === 'timed_out') && job.failureReason !== undefined) {
    out.push({ role: 'assistant', text: merchantMessage(job.failureReason), createdAt: ended });
  } else if (job.state === 'timed_out') {
    out.push({ role: 'assistant', text: words.JOB_TIMED_OUT, createdAt: ended });
  } else if (job.state === 'cancelled') {
    out.push({ role: 'assistant', text: words.JOB_STOPPED, createdAt: ended });
  }
  return out;
}

/** The one sentence about the project's state, from the latest job and whether anything was ever built. */
export function verdictOf(latest: JobRecord | undefined, built: boolean): Verdict {
  if (latest !== undefined && latest.state === 'waiting_answer') return { kind: 'waiting', label: words.VERDICT_WAITING, tone: '' };
  if (latest !== undefined && WORKING.has(latest.state)) {
    return { kind: 'building', label: built ? words.VERDICT_EDITING : words.VERDICT_BUILDING, tone: 'busy' };
  }
  if (latest !== undefined && (latest.state === 'failed' || latest.state === 'timed_out')) {
    const detail = latest.failureReason === undefined ? words.JOB_TIMED_OUT : merchantMessage(latest.failureReason);
    return built
      ? { kind: 'edit-failed', label: words.editFailed(detail), tone: 'warn' }
      : { kind: 'build-failed', label: words.buildFailed(detail), tone: 'fail' };
  }
  if (!built) return { kind: 'unbuilt', label: words.VERDICT_UNBUILT, tone: '' };
  return { kind: 'ready', label: words.VERDICT_READY, tone: 'live' };
}
