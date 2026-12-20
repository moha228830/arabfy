// The live feed of the editor (spec 13.3): the job's events, said in the names the page's stream
// reader knows (`turn.started`, `assistant.delta`, `tool.call.started`, `tool.result`). It adds
// to the page only what is happening now; the settled truth (the transcript, the question, the
// verdict) is what `/state` returns, from the same events, so a feed that was missed loses nothing.
import type { JobEventRecord, JobRecord } from '../../studio/index.ts';
import * as words from '../domain/studio-messages.ts';
import type { CompatStudio } from './studio-port.ts';

export interface Frame {
  readonly id: number;
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

function text(payload: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** What one event says to the live reader; most say nothing (a note of the platform is not for the merchant's eyes). */
export function framesOf(event: JobEventRecord): Frame[] {
  const { payload, seq } = event;
  const frame = (type: string, body: Readonly<Record<string, unknown>>): Frame => ({ id: seq, type, payload: body });
  if (event.kind === 'state') {
    const to = text(payload, 'to');
    const reason = text(payload, 'reason');
    return to === 'running' && (reason === 'claimed' || reason === 'answered') ? [frame('turn.started', {})] : [];
  }
  if (event.kind === 'step') {
    if (payload['ignored'] !== undefined || payload['failure'] !== undefined) return [];
    const callId = `c${String(seq)}`;
    const file = text(payload, 'file');
    const tool = text(payload, 'tool');
    if (file !== undefined) return [frame('tool.call.started', { call_id: callId, describe: words.writingFile(file) }), frame('tool.result', { call_id: callId })];
    if (tool !== undefined) return [frame('tool.call.started', { call_id: callId, describe: words.usingTool(tool) }), frame('tool.result', { call_id: callId })];
    const said = text(payload, 'text');
    return said === undefined ? [] : [frame('assistant.delta', { text: said })];
  }
  if (event.kind === 'question') {
    const asked = text(payload, 'text');
    return asked === undefined ? [] : [frame('assistant.delta', { text: asked.split('\n').filter((line) => !line.startsWith('- ')).join('\n') })];
  }
  return [];
}

export interface Feed {
  /** The frames that came since the last call. The first call only learns where the job is now. */
  poll(): Promise<Frame[]>;
}

/** Follows the store's newest job, and a new one when it starts, from where it is now. */
export function openFeed(studio: Pick<CompatStudio, 'jobs'>, storeId: string): Feed {
  let following: string | undefined;
  let seen = 0;
  let started = false;

  const latest = async (): Promise<JobRecord | undefined> => (await studio.jobs.recentJobs({ storeId, limit: 1 }))[0];

  return {
    async poll() {
      const job = await latest();
      if (job === undefined) {
        started = true;
        return [];
      }
      const events = await studio.jobs.events({ storeId, jobId: job.id });
      if (!started) {
        started = true;
        following = job.id;
        seen = events.at(-1)?.seq ?? 0;
        return [];
      }
      if (following !== job.id) {
        // A job began since the last look: all of its events are new.
        following = job.id;
        seen = 0;
      }
      const fresh = events.filter((event) => event.seq > seen);
      seen = fresh.at(-1)?.seq ?? seen;
      return fresh.flatMap((event) => framesOf(event));
    },
  };
}
