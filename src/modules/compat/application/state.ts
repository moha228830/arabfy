// GET /api/projects/:id/state (spec 13.3): the one call the editor lives on. Everything in it is
// read off the job rows and their events (spec 12.2 rule 7), never from a second state kept for
// the page. The preview is always ready: it is the renderer's page with a token, not a machine
// that must start, and its address carries the full origin with the port (the page pins the
// frame's messages to it).
import type { Principal } from '../../../kernel/actor.ts';
import { previewOrigin, storeOrigin } from '../../../kernel/http/urls.ts';
import * as words from '../domain/studio-messages.ts';
import type { CompatDeps } from './deps.ts';
import { tierOf } from './points.ts';
import { failureOf, isBusy, messagesOf, openQuestion, requestOf, verdictOf, type JobWithEvents, type ViewMessage } from './job-view.ts';
import { generationOf, type Generation } from './generation.ts';
import { keeperOf } from './preview-link.ts';
import { actorOf, studioOf, summaryOf } from './studio-access.ts';
import type { CompatStudio } from './studio-port.ts';

/** How many of the latest jobs make the transcript. */
const TRANSCRIPT_JOBS = 4;
const MICRO_PER_USD = 1_000_000;
const MAX_LABEL = 80;

export interface StateAnswer {
  readonly status: { readonly busy: boolean };
  readonly verdict: ReturnType<typeof verdictOf>;
  /** The loading state the page draws while a build works, and where a failed one stopped. */
  readonly generation?: Generation;
  /** Whether a version was ever built: «نشر» has nothing to publish until it was. */
  readonly built: boolean;
  /** How the last request ended when it failed, and the words to send again for «أعد المحاولة». */
  readonly failure?: { readonly text: string; readonly retry: string };
  readonly messages: readonly ViewMessage[];
  readonly question?: ReturnType<typeof openQuestion>;
  readonly spend: { readonly steps: number; readonly requests: number; readonly input: number; readonly output: number };
  readonly turnSpend?: { readonly input: number; readonly output: number; readonly usd: number; readonly elapsedMs: number };
  readonly stopped?: { readonly at: number; readonly spend: { readonly input: number; readonly output: number; readonly usd: number; readonly elapsedMs: number } };
  readonly workMs?: number;
  /** `live`: the build is showing its work on the address (spec 11.8); it moves with every new snapshot, so the page reloads the frame. */
  readonly preview: { readonly state: 'ready'; readonly label: string; readonly url?: string; readonly live?: number };
  readonly publish: 'never' | 'live' | 'stale';
  readonly liveUrl: string;
  readonly resume: { readonly allowed: boolean; readonly reason: string };
  readonly surfaces: readonly never[];
  readonly accounts: { readonly accounts: readonly never[] };
  readonly connections: readonly never[];
  /** The tier the store picked, or the platform's default. */
  readonly tierId: string;
}

/** Whether the version a job made went live (it is published, or was before a newer one took its place). */
function wasPublished(versionId: string | undefined, versions: readonly { readonly id: string; readonly status: string }[]): boolean {
  const made = versions.find((version) => version.id === versionId);
  return made !== undefined && made.status !== 'passed';
}

/** The jobs of a store, newest first, each with its events oldest first. */
export async function historyOf(studio: CompatStudio, storeId: string): Promise<JobWithEvents[]> {
  const jobs = (await studio.jobs.recentJobs({ storeId, limit: TRANSCRIPT_JOBS })).slice(0, TRANSCRIPT_JOBS);
  return Promise.all(jobs.map(async (job) => ({ job, events: await studio.jobs.events({ storeId, jobId: job.id }) })));
}

const labelOf = (text: string): string => (text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL)}…` : text);

function elapsedMs(entry: JobWithEvents, now: number): number {
  const { job } = entry;
  return job.workMs + (job.workStartedAt === undefined ? 0 : Math.max(0, now - job.workStartedAt.getTime()));
}

export async function readState(deps: CompatDeps, principal: Principal, rawId: string): Promise<StateAnswer> {
  const actor = await actorOf(deps, principal, rawId);
  const studio = studioOf(deps);
  const storeId = actor.storeId;
  const store = await summaryOf(deps, principal, storeId);
  const history = await historyOf(studio, storeId);
  const latest = history[0];
  const versions = await studio.versions.list(storeId);
  // What the page shows and publishes is the working draft's head, or the live version when none waits (spec 11.4.1).
  const shownVersion = (await studio.versions.head(storeId))?.id ?? versions[0]?.id;
  const publishedId = versions.find((version) => version.status === 'published')?.id;
  const built = versions.length > 0;
  const now = deps.clock.now().getTime();

  const messages = history
    .toReversed()
    .flatMap((entry) => messagesOf(entry, entry.job.state === 'succeeded' ? labelOf(requestOf(entry.job)) : undefined, wasPublished(entry.job.resultThemeVersionId, versions)));
  const spent = latest === undefined ? 0n : await studio.spentOnJob(storeId, latest.job.id);
  const usd = Number(spent) / MICRO_PER_USD;
  const turn = latest === undefined ? undefined : { input: 0, output: 0, usd, elapsedMs: elapsedMs(latest, now) };

  let preview: StateAnswer['preview'] = { state: 'ready', label: words.PREVIEW_NONE };
  const live = await studio.live?.(storeId);
  if (shownVersion !== undefined) {
    const token = await keeperOf(studio, deps.clock).tokenFor(storeId, shownVersion);
    preview = { state: 'ready', label: words.PREVIEW_READY, url: previewOrigin(deps.urls, token, store.subdomain) };
  } else if (live !== undefined) {
    // A first build has no version to point an address at: the build's own address shows it (spec 11.8).
    preview = { state: 'ready', label: words.PREVIEW_READY, url: previewOrigin(deps.urls, live.token, store.subdomain) };
  }
  if (live !== undefined) preview = { ...preview, live: live.seq };
  const question = openQuestion(latest);
  const generation = generationOf(latest);
  const livePublished = publishedId !== undefined;
  const failureText = latest === undefined ? undefined : failureOf(latest.job);
  return {
    status: { busy: isBusy(latest?.job) },
    verdict: verdictOf(latest?.job, built),
    built,
    ...(latest === undefined || failureText === undefined ? {} : { failure: { text: failureText, retry: requestOf(latest.job) } }),
    ...(generation === undefined ? {} : { generation }),
    messages,
    ...(question === undefined ? {} : { question }),
    spend: { steps: latest?.job.modelRequests ?? 0, requests: latest?.job.modelRequests ?? 0, input: 0, output: 0 },
    ...(turn === undefined ? {} : { turnSpend: turn, workMs: turn.elapsedMs }),
    ...(latest?.job.state === 'cancelled' && turn !== undefined ? { stopped: { at: latest.job.stateSince.getTime(), spend: turn } } : {}),
    preview,
    publish: !livePublished ? 'never' : shownVersion === publishedId ? 'live' : 'stale',
    liveUrl: storeOrigin(deps.urls, store.subdomain),
    // A stopped request can be carried on (the page's «أكمِل البناء»); nothing else is resumed.
    resume: { allowed: !isBusy(latest?.job) && latest?.job.state === 'cancelled', reason: '' },
    surfaces: [],
    accounts: { accounts: [] },
    connections: [],
    tierId: tierOf(studio, await studio.tierChoices.get(storeId)),
  };
}
