// An in-memory studio for the editor's routes: jobs the test moves by hand, a ledger of a few
// rows, theme versions and preview tokens that are counted. What the routes tell the page is
// read off these, so a test says what happened (a job asked, a version passed) and then what the page sees.
import { randomUUID } from 'node:crypto';
import { createAttachmentShelf } from '../../src/modules/studio/index.ts';
import type { MemoryShelf, JobEventRecord, JobRecord, JobState, StatementRow } from '../../src/modules/studio/index.ts';
import type { CompatStudio, VersionRow } from '../../src/modules/compat/index.ts';

export const IDLE_MS = 2 * 60 * 60 * 1000;

export interface FakeStudio {
  readonly studio: CompatStudio;
  readonly jobs: JobRecord[];
  readonly events: Map<string, JobEventRecord[]>;
  readonly versions: VersionRow[];
  readonly issued: string[];
  readonly renewed: string[];
  readonly published: string[];
  readonly stopped: string[];
  readonly ledger: StatementRow[];
  /** The files attached, as the studio holds them (what read_upload would list for a job). */
  readonly shelf: MemoryShelf;
  cap: bigint;
  /** Sets the state of a job and, when given, adds an event (the way the runner would). */
  move(jobId: string, state: JobState, event?: { kind: JobEventRecord['kind']; payload: Record<string, unknown> }): void;
  addVersion(row: Partial<VersionRow>): VersionRow;
  /** Names the head the page shows and publishes, when it is not simply the newest version (a working draft older than an orphan). */
  setHead(id: string, kind: 'working' | 'published'): void;
}

export function createFakeStudio(): FakeStudio {
  const shelf = createAttachmentShelf();
  const chosen = new Map<string, string>();
  const jobs: JobRecord[] = [];
  const events = new Map<string, JobEventRecord[]>();
  const versions: VersionRow[] = [];
  const issued: string[] = [];
  const renewed: string[] = [];
  const published: string[] = [];
  const stopped: string[] = [];
  const ledger: StatementRow[] = [];
  let seq = 0;
  const self: { cap: bigint } = { cap: 5_000_000n };
  let clock = 0;
  let headed: { id: string; kind: 'working' | 'published' } | undefined;

  const put = (job: JobRecord): void => {
    const at = jobs.findIndex((one) => one.id === job.id);
    if (at < 0) jobs.unshift(job);
    else jobs[at] = job;
  };
  const note = (jobId: string, kind: JobEventRecord['kind'], payload: Record<string, unknown>): void => {
    seq += 1;
    events.set(jobId, [...(events.get(jobId) ?? []), { seq, kind, payload, createdAt: new Date(1_900_000_000_000 + (clock += 1000)) }]);
  };

  const studio: CompatStudio = {
    jobs: {
      createJob: (input) => {
        if (jobs.some((job) => ['queued', 'running', 'waiting_answer', 'gating', 'repairing'].includes(job.state) && job.storeId === input.storeId))
          return Promise.resolve({ ok: false, reason: 'active_job_exists' });
        const job: JobRecord = {
          storeId: input.storeId, id: randomUUID(), accountId: input.accountId, kind: input.kind, state: 'queued', request: input.request,
          failureReason: undefined, lastReason: undefined, summary: undefined, attempt: 0, repairCount: 0, modelRequests: 0, themeChanged: false, dataChanged: false,
          baseThemeVersionId: undefined, uiLocale: input.uiLocale, resultThemeVersionId: undefined, leaseOwner: undefined, heartbeatAt: undefined,
          createdAt: new Date(1_900_000_000_000), stateSince: new Date(1_900_000_000_000), workMs: 0, workStartedAt: undefined,
        };
        put(job);
        return Promise.resolve({ ok: true, job, token: 'job-token' });
      },
      answer: (input) => {
        const job = jobs.find((one) => one.id === input.jobId);
        if (job?.state !== 'waiting_answer') return Promise.resolve({ ok: false, reason: 'lost' });
        note(job.id, 'answer', { text: input.text });
        const next = { ...job, state: 'running' as const };
        put(next);
        note(job.id, 'state', { from: 'waiting_answer', to: 'running', reason: 'answered', attempt: 0 });
        return Promise.resolve({ ok: true, job: next });
      },
      events: (input) => Promise.resolve(events.get(input.jobId) ?? []),
      recentJobs: (input) => Promise.resolve(jobs.filter((job) => job.storeId === input.storeId).slice(0, input.limit ?? 50)),
    },
    stop: (address) => {
      const job = jobs.find((one) => one.id === address.jobId);
      if (job === undefined) return Promise.resolve({ ok: false, reason: 'not_found' });
      stopped.push(job.id);
      const next = { ...job, state: 'cancelled' as const };
      put(next);
      return Promise.resolve({ ok: true, job: next });
    },
    attachments: shelf,
    balance: () => {
      const spent = ledger.reduce((sum, row) => sum + row.costMicroUsd, 0n);
      return Promise.resolve({ capMicroUsd: self.cap, spentMicroUsd: spent, leftMicroUsd: self.cap > spent ? self.cap - spent : 0n });
    },
    statement: { rows: (_account, offset, limit) => Promise.resolve(ledger.slice(offset, offset + limit)) },
    spentOnJob: (_store, jobId) => Promise.resolve(ledger.filter((row) => row.jobId === jobId).reduce((sum, row) => sum + row.costMicroUsd, 0n)),
    versions: {
      list: () => Promise.resolve(versions),
      // The head is the newest passed version, the way these tests have always read «the draft».
      head: () => {
        if (headed !== undefined) return Promise.resolve(headed);
        const [newest] = versions;
        return Promise.resolve(newest === undefined ? undefined : { id: newest.id, kind: newest.status === 'published' ? ('published' as const) : ('working' as const) });
      },
      publish: (_store, versionId) => {
        const found = versions.find((row) => row.id === versionId);
        if (found === undefined) return Promise.resolve({ ok: false, reason: 'not_found' });
        published.push(versionId);
        for (const [index, row] of versions.entries()) versions[index] = { ...row, status: row.id === versionId ? 'published' : row.status === 'published' ? 'superseded' : row.status };
        return Promise.resolve({ ok: true });
      },
      revertTo: (_store, versionId) => {
        const found = versions.find((row) => row.id === versionId);
        if (found === undefined) return Promise.resolve({ ok: false, reason: 'not_found' });
        const made = { ...found, id: randomUUID(), status: 'passed' as const, at: new Date(found.at.getTime() + 60_000) };
        versions.unshift(made);
        return Promise.resolve({ ok: true, versionId: made.id });
      },
    },
    previews: {
      issue: (_store, versionId) => {
        const token = String(issued.length + 1).padStart(20, '0');
        issued.push(`${token}:${versionId}`);
        return Promise.resolve({ token });
      },
      renew: (_store, token) => {
        renewed.push(token);
        return Promise.resolve(true);
      },
    },
    tiers: [
      { id: 'balanced', alias: { ar: 'متوازن', en: 'Balanced' }, description: { ar: 'وصف', en: 'About' }, costBand: 2, vision: true },
      { id: 'deep', alias: { ar: 'عميق', en: 'Deep' }, description: { ar: 'وصف', en: 'About' }, costBand: 3, vision: true },
    ],
    defaultTierId: 'balanced',
    tierChoices: {
      get: (storeId) => Promise.resolve(chosen.get(storeId)),
      set: (storeId, tierId) => Promise.resolve(void chosen.set(storeId, tierId)),
      many: (storeIds) => Promise.resolve(new Map(storeIds.flatMap((id) => (chosen.has(id) ? [[id, chosen.get(id) ?? ''] as const] : [])))),
    },
    buildFloorUnits: 500,
    previewIdleMs: IDLE_MS,
  };

  return {
    studio, shelf, jobs, events, versions, issued, renewed, published, stopped, ledger,
    get cap() { return self.cap; },
    set cap(value: bigint) { self.cap = value; },
    move(jobId, state, event) {
      const job = jobs.find((one) => one.id === jobId);
      if (job === undefined) throw new Error('no such job');
      put({ ...job, state });
      note(jobId, 'state', { from: job.state, to: state, reason: 'claimed', attempt: 0 });
      if (event !== undefined) note(jobId, event.kind, event.payload);
    },
    setHead(id, kind) {
      headed = { id, kind };
    },
    addVersion(row) {
      const made: VersionRow = { id: randomUUID(), status: 'passed', at: new Date(1_900_000_100_000), label: undefined, changedFiles: undefined, ...row };
      versions.unshift(made);
      return made;
    },
  };
}
