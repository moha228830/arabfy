// What the editor shows of a store's building, computed from ONE source: the job rows and the
// job's own events (spec 13.3, 12.2 rule 7). No state is kept for the page: the transcript, the
// question, the verdict and the stop note are all read off the same records on every call.
import { ATTACHMENTS_MARK, merchantMessage, type JobEventRecord, type JobRecord } from '../../studio/index.ts';
import * as gate from '../domain/gate-words.ts';
import { fileStep, languageOfRequest, safeSpeech, stepFor, type Language } from '../domain/step-words.ts';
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

const WORKING: ReadonlySet<string> = new Set(['queued', 'running', 'gating', 'repairing']);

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

/** The progress rows of the engine: what it said, which kind of work it did. Notes of the platform, commands, paths and tool names are never shown. */
function stepOf(event: JobEventRecord, language: Language): Omit<ViewMessage, 'createdAt'> | undefined {
  const { payload } = event;
  if (payload['ignored'] !== undefined || payload['failure'] !== undefined || payload['gate'] !== undefined) return undefined;
  if (textOf(payload, 'file') !== undefined) return { role: 'tool', ...toolRow(fileStep(language)) };
  const tool = textOf(payload, 'tool');
  if (tool !== undefined) return { role: 'tool', ...toolRow(stepFor(tool, language)) };
  const said = textOf(payload, 'text');
  const text = said === undefined ? undefined : safeSpeech(said);
  return text === undefined ? undefined : { role: 'assistant', text };
}

const toolRow = (step: { readonly tool: string; readonly text: string }): { readonly tool: string; readonly text: string } => ({ tool: step.tool, text: step.text });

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

/** The reasons a gate round gave, when the runner noted them beside its verdict. */
function reasonsOf(payload: Readonly<Record<string, unknown>>, language: Language): string {
  const list = recordOf(payload['gate'])['reasons'];
  if (!Array.isArray(list)) return '';
  const reasons = list.flatMap((one: unknown) => {
    const row = recordOf(one);
    const ar = row['ar'];
    const en = row['en'];
    return typeof ar === 'string' && typeof en === 'string' ? [{ ar, en }] : [];
  });
  return gate.reasonsText(reasons, language);
}

function recordOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {};
}

/**
 * One job's part of the transcript: his words, the engine's steps, his answers, and how it ended.
 * The gate's verdict is the platform's: a round the gate refused is told as refused, and the AI's
 * last words before it (which may claim it passed) are not shown as the outcome.
 */
export function messagesOf({ job, events }: JobWithEvents, versionLabel: string | undefined, published = false): ViewMessage[] {
  const language = languageOf(job);
  const out: ViewMessage[] = [{ role: 'user', text: requestOf(job), createdAt: job.createdAt.getTime() }];
  let lastSpeech: ViewMessage | undefined;
  let lastVerdict: { readonly row: ViewMessage; readonly checker: string } | undefined;
  const push = (row: ViewMessage): void => {
    // The same step twice in a row (a tool, then the file it wrote) is one row.
    const before = out.at(-1);
    if (row.role === 'tool' && before?.role === 'tool' && before.text === row.text) return;
    out.push(row);
  };
  for (const event of events) {
    const at = event.createdAt.getTime();
    if (event.kind === 'step') {
      const noted = event.payload['gate'];
      if (noted !== undefined && lastVerdict !== undefined) {
        const reasons = reasonsOf(event.payload, language);
        const index = out.indexOf(lastVerdict.row);
        if (index !== -1) out[index] = { ...lastVerdict.row, text: gate.gateFailed(lastVerdict.checker, reasons, language) };
        lastVerdict = { row: out[index] ?? lastVerdict.row, checker: lastVerdict.checker };
        continue;
      }
      const step = stepOf(event, language);
      if (step === undefined) continue;
      const row = { ...step, createdAt: at };
      push(row);
      if (row.role === 'assistant') lastSpeech = row;
    } else if (event.kind === 'gate_result') {
      if (event.payload['passed'] === false) {
        // What the AI said just before the gate ran is not the outcome: the gate's word is.
        if (lastSpeech !== undefined) out.splice(out.indexOf(lastSpeech), 1);
        lastSpeech = undefined;
        const checker = typeof event.payload['checker'] === 'string' ? event.payload['checker'] : 'theme_gate';
        const row: ViewMessage = { role: 'assistant', text: gate.gateFailed(checker, '', language), createdAt: at };
        out.push(row);
        lastVerdict = { row, checker };
      } else {
        lastSpeech = undefined;
      }
    } else if (event.kind === 'state' && event.payload['to'] === 'repairing' && lastVerdict !== undefined) {
      const index = out.indexOf(lastVerdict.row);
      const row = out[index];
      if (row !== undefined) {
        out[index] = { ...row, text: `${row.text} ${gate.fixingNow(language)}` };
        lastVerdict = { row: out[index] ?? row, checker: lastVerdict.checker };
      }
    } else if (event.kind === 'question') {
      const text = textOf(event.payload, 'text');
      if (text !== undefined) out.push({ role: 'assistant', text: parseQuestion(text).ask, createdAt: at });
    } else if (event.kind === 'answer') {
      const text = textOf(event.payload, 'text');
      if (text !== undefined) out.push({ role: 'user', text, createdAt: at });
    }
  }
  const ended = job.stateSince.getTime();
  if (job.state === 'succeeded') {
    out.push({ role: 'assistant', text: versionLabel === undefined ? gate.draftsPassed(language) : gate.gatePassed(published, language), createdAt: ended });
    if (versionLabel !== undefined) out.push({ role: 'assistant', kind: 'version', text: versionLabel, createdAt: ended });
  }
  const failure = failureOf(job);
  if (failure !== undefined && (job.failureReason !== undefined || job.state === 'timed_out')) {
    out.push({ role: 'assistant', text: failure, createdAt: ended });
  } else if (job.state === 'cancelled') {
    out.push({ role: 'assistant', text: words.JOB_STOPPED, createdAt: ended });
  }
  return out;
}

/** What a failed build says, in the page's language where the platform has the sentence in both. */
function failureText(reason: NonNullable<JobRecord['failureReason']>, language: Language): string {
  if (reason === 'design_rejected' && language === 'en') return gate.rejectedFinal(language);
  if (reason === 'draft_moved') return gate.draftMoved(language);
  if (language === 'en' && gate.isEnglishFailure(reason)) return gate.failureInEnglish(reason);
  return merchantMessage(reason);
}

/** What a failed or timed-out job says of itself, in the job's language: the sentence the transcript ends with and the preview shows. */
export function failureOf(job: JobRecord): string | undefined {
  if (job.state !== 'failed' && job.state !== 'timed_out') return undefined;
  const language = languageOf(job);
  if (job.failureReason !== undefined) return failureText(job.failureReason, language);
  return language === 'en' ? gate.timedOutInEnglish() : words.JOB_TIMED_OUT;
}

/** The language a job is told in: the page language the merchant asked in, kept with the job; for an older job, the one its request was written in. */
export const languageOf = (job: JobRecord): Language => job.uiLocale ?? languageOfRequest(requestOf(job));

/** The one sentence about the project's state, from the latest job and whether anything was ever built. */
export function verdictOf(latest: JobRecord | undefined, built: boolean): Verdict {
  if (latest !== undefined && latest.state === 'waiting_answer') return { kind: 'waiting', label: words.VERDICT_WAITING, tone: '' };
  if (latest !== undefined && WORKING.has(latest.state)) {
    return { kind: 'building', label: built ? words.VERDICT_EDITING : words.VERDICT_BUILDING, tone: 'busy' };
  }
  if (latest !== undefined && (latest.state === 'failed' || latest.state === 'timed_out')) {
    // Short on purpose: the pill is one line of the top bar. The reason has its own places (the preview, the chat).
    return built
      ? { kind: 'edit-failed', label: words.EDIT_FAILED, tone: 'warn' }
      : { kind: 'build-failed', label: words.BUILD_FAILED, tone: 'fail' };
  }
  if (!built) return { kind: 'unbuilt', label: words.VERDICT_UNBUILT, tone: '' };
  return { kind: 'ready', label: words.VERDICT_READY, tone: 'live' };
}
