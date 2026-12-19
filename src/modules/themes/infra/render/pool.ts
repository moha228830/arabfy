// The worker pool and its external timer (spec §11.6): the property that holds
// when liquidjs' own limits do not. Each render runs on one worker of a fixed
// pool; the main thread keeps a timer per render and, on expiry, terminates
// that worker, starts a replacement and answers `timeout`. The other workers
// are not touched, so another store's render in the same moment is not slowed.
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { LIMITS } from '../../domain/contract.ts';
import type { RenderRequest, RenderResult, ThemeSource } from '../../domain/render-types.ts';
import type { LiquidLimits } from './engine.ts';
import { isFromWorker, type RenderMessage, type WorkerData } from './protocol.ts';

export interface RenderPoolOptions {
  /** Number of workers. Default: min(4, CPU count). */
  readonly size?: number;
  /** External kill timer per render. Default LIMITS.renderTimeoutMs. */
  readonly renderTimeoutMs?: number;
  /** How long a request may wait for a free worker. Default: the render timeout. */
  readonly queueTimeoutMs?: number;
  /** Module that exports `openStorefrontData`. Default: infra/data/open.ts. Tests inject a fake. */
  readonly dataModule?: URL | string;
  /** Overrides of liquidjs' own limits (a test seam: they are the second layer). */
  readonly liquidLimits?: Partial<LiquidLimits>;
  /** Parsed themes kept per worker (by version id). Default 16. */
  readonly engineCacheSize?: number;
  /** Heap cap per worker, so one runaway render cannot take the process down. Default 512. */
  readonly workerHeapMb?: number;
  /** Passed to the data module through `workerData.extra` (tests). */
  readonly workerExtra?: unknown;
}

export interface RenderPoolStats {
  readonly size: number;
  /** Workers alive, starting ones included. */
  readonly alive: number;
  /** Workers terminated by the timer or lost to a crash. */
  readonly killed: number;
  readonly spawned: number;
  readonly queued: number;
  /** Render messages that carried the theme's files (a worker did not hold the version). */
  readonly filesSent: number;
  /** Render messages that left the files out (the worker held the version). */
  readonly filesSkipped: number;
  /** Workers that answered "I do not hold it" to a render sent without files; those renders were sent again with them. */
  readonly filesRequested: number;
}

export interface RenderPool {
  render(request: RenderRequest): Promise<RenderResult>;
  close(): Promise<void>;
  /** Resolves when every worker of the pool is up and idle-capable. */
  ready(): Promise<void>;
  stats(): RenderPoolStats;
}

interface Job {
  readonly id: number;
  readonly request: RenderRequest;
  readonly resolve: (result: RenderResult) => void;
  queueTimer: NodeJS.Timeout | undefined;
  timer: NodeJS.Timeout | undefined;
  startedAt: number;
}

interface Slot {
  readonly worker: Worker;
  ready: boolean;
  everReady: boolean;
  dead: boolean;
  job: Job | undefined;
  /**
   * The versions this worker holds, oldest use first, mirroring the worker's own bounded cache.
   * Each is remembered with the very files object that was sent, weakly: a request that comes with
   * other files under the same id is a different theme and crosses with its files.
   */
  readonly held: Map<string, WeakRef<ThemeSource>>;
}

const WORKER_URL = new URL('./worker.ts', import.meta.url);
const DEFAULT_DATA_MODULE = new URL('../data/open.ts', import.meta.url);
/** Workers that die before they are ready this many times in a row mean a broken setup, not bad luck. */
const MAX_STARTUP_FAILURES = 3;

const timeoutResult = (ms: number): RenderResult => ({ ok: false, failure: { kind: 'timeout' }, ms });

class WorkerPool implements RenderPool {
  private readonly size: number;
  private readonly renderTimeoutMs: number;
  private readonly queueTimeoutMs: number;
  private readonly workerData: WorkerData;
  private readonly heapMb: number;
  private readonly slots = new Set<Slot>();
  private readonly queue: Job[] = [];
  private readonly waiters: { resolve: () => void; reject: (error: Error) => void }[] = [];
  private nextId = 1;
  private closed = false;
  private broken: string | undefined;
  private startupFailures = 0;
  private killed = 0;
  private spawned = 0;
  private filesSent = 0;
  private filesSkipped = 0;
  private filesRequested = 0;
  private readonly engineCacheSize: number;

  constructor(options: RenderPoolOptions) {
    this.size = Math.max(1, options.size ?? Math.min(4, availableParallelism()));
    this.renderTimeoutMs = options.renderTimeoutMs ?? LIMITS.renderTimeoutMs;
    this.queueTimeoutMs = options.queueTimeoutMs ?? this.renderTimeoutMs;
    this.heapMb = options.workerHeapMb ?? 512;
    this.engineCacheSize = Math.max(1, options.engineCacheSize ?? 16);
    this.workerData = {
      config: {
        dataModule: String(options.dataModule ?? DEFAULT_DATA_MODULE),
        limits: options.liquidLimits ?? {},
        engineCacheSize: this.engineCacheSize,
      },
      extra: options.workerExtra,
    };
    for (let i = 0; i < this.size; i += 1) this.spawn();
  }

  render(request: RenderRequest): Promise<RenderResult> {
    if (this.closed) return Promise.resolve(timeoutResult(0));
    if (this.broken !== undefined) {
      return Promise.resolve({ ok: false, failure: { kind: 'liquid', message: `render pool unavailable: ${this.broken}`, file: undefined }, ms: 0 });
    }
    return new Promise((resolve) => {
      const job: Job = { id: this.nextId, request, resolve, queueTimer: undefined, timer: undefined, startedAt: 0 };
      this.nextId += 1;
      job.queueTimer = setTimeout(() => this.expireQueued(job), this.queueTimeoutMs);
      this.queue.push(job);
      this.dispatch();
    });
  }

  ready(): Promise<void> {
    if (this.broken !== undefined) return Promise.reject(new Error(this.broken));
    if (this.isReady()) return Promise.resolve();
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  stats(): RenderPoolStats {
    return {
      size: this.size,
      alive: this.slots.size,
      killed: this.killed,
      spawned: this.spawned,
      queued: this.queue.length,
      filesSent: this.filesSent,
      filesSkipped: this.filesSkipped,
      filesRequested: this.filesRequested,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const job of this.queue.splice(0)) this.settle(job, timeoutResult(0));
    const stopping: Promise<number>[] = [];
    for (const slot of this.slots) {
      slot.dead = true;
      if (slot.job !== undefined) this.settle(slot.job, timeoutResult(performance.now() - slot.job.startedAt));
      slot.job = undefined;
      stopping.push(slot.worker.terminate());
    }
    this.slots.clear();
    await Promise.all(stopping);
    this.flushWaiters();
  }

  private isReady(): boolean {
    return this.closed || (this.slots.size === this.size && [...this.slots].every((slot) => slot.ready));
  }

  private flushWaiters(): void {
    if (!this.isReady()) return;
    for (const waiter of this.waiters.splice(0)) waiter.resolve();
  }

  private spawn(): void {
    const worker = new Worker(WORKER_URL, {
      workerData: this.workerData,
      resourceLimits: { maxOldGenerationSizeMb: this.heapMb },
    });
    // A new worker holds nothing, whatever the one it replaces held.
    const slot: Slot = { worker, ready: false, everReady: false, dead: false, job: undefined, held: new Map() };
    this.slots.add(slot);
    this.spawned += 1;
    worker.on('message', (message: unknown) => this.onMessage(slot, message));
    worker.on('error', (error: Error) => this.onLost(slot, error));
    worker.on('exit', (code: number) => this.onLost(slot, new Error(`worker exited with code ${code}`)));
  }

  private onMessage(slot: Slot, message: unknown): void {
    if (slot.dead || !isFromWorker(message)) return;
    if (message.type === 'ready') {
      slot.ready = true;
      slot.everReady = true;
      this.startupFailures = 0;
      this.dispatch();
      this.flushWaiters();
      return;
    }
    const job = slot.job;
    if (job === undefined || job.id !== message.id) return;
    if (message.type === 'need_files') {
      // The worker does not hold the version after all: what the pool believed of it was wrong, so it forgets it and sends again with the files.
      slot.held.delete(job.request.themeVersionId);
      this.filesSkipped -= 1;
      this.filesRequested += 1;
      this.post(slot, job);
      return;
    }
    slot.job = undefined;
    this.settle(job, message.result);
    this.dispatch();
  }

  /** A worker died on its own (crash, out of memory, bad module): answer its render and replace it. */
  private onLost(slot: Slot, error: Error): void {
    if (slot.dead) return;
    const job = slot.job;
    this.retire(slot);
    if (!slot.everReady) {
      this.startupFailures += 1;
      if (this.startupFailures >= MAX_STARTUP_FAILURES) this.breakPool(error.message);
    }
    if (job !== undefined) {
      const outOfMemory = 'code' in error && error.code === 'ERR_WORKER_OUT_OF_MEMORY';
      // A render that exhausts memory is a runaway render, the same as one that outlives the timer.
      this.settle(job, outOfMemory ? timeoutResult(performance.now() - job.startedAt) : { ok: false, failure: { kind: 'liquid', message: `render worker failed: ${error.message}`, file: undefined }, ms: performance.now() - job.startedAt });
    }
    this.replace();
  }

  private breakPool(reason: string): void {
    this.broken = reason;
    for (const job of this.queue.splice(0)) {
      this.settle(job, { ok: false, failure: { kind: 'liquid', message: `render pool unavailable: ${reason}`, file: undefined }, ms: 0 });
    }
    for (const waiter of this.waiters.splice(0)) waiter.reject(new Error(reason));
  }

  private retire(slot: Slot): void {
    slot.dead = true;
    slot.job = undefined;
    this.slots.delete(slot);
    this.killed += 1;
    slot.worker.terminate().catch(() => undefined);
  }

  private replace(): void {
    if (!this.closed && this.broken === undefined) this.spawn();
    this.dispatch();
  }

  /** The external timer fired: this worker goes, the render is a timeout, nobody else is touched. */
  private kill(slot: Slot): void {
    const job = slot.job;
    if (job === undefined || slot.dead) return;
    this.retire(slot);
    this.settle(job, timeoutResult(performance.now() - job.startedAt));
    this.replace();
  }

  private expireQueued(job: Job): void {
    const index = this.queue.indexOf(job);
    if (index === -1) return;
    this.queue.splice(index, 1);
    this.settle(job, timeoutResult(0));
  }

  private settle(job: Job, result: RenderResult): void {
    clearTimeout(job.queueTimer);
    clearTimeout(job.timer);
    job.resolve(result);
  }

  /** Sends a job to its slot: with the theme's files when the worker may not hold them, without when it does. */
  private post(slot: Slot, job: Job): void {
    const { files, ...rest } = job.request;
    const id = rest.themeVersionId;
    const holds = slot.held.get(id)?.deref() === files;
    // The mirror of the worker's cache: this version is now the newest use, and the oldest ones fall out.
    slot.held.delete(id);
    slot.held.set(id, new WeakRef(files));
    for (const oldest of slot.held.keys()) {
      if (slot.held.size <= this.engineCacheSize) break;
      slot.held.delete(oldest);
    }
    if (holds) this.filesSkipped += 1;
    else this.filesSent += 1;
    const message: RenderMessage = { type: 'render', id: job.id, request: holds ? rest : { ...rest, files } };
    // The empty transfer list is for the worker API; this is not a window message.
    slot.worker.postMessage(message, []);
  }

  /** The idle worker to run a job on: one that already holds its version when there is one, so its files need not cross. */
  private pick(job: Job): Slot | undefined {
    let idle: Slot | undefined;
    for (const slot of this.slots) {
      if (!slot.ready || slot.job !== undefined || slot.dead) continue;
      if (slot.held.get(job.request.themeVersionId)?.deref() === job.request.files) return slot;
      idle ??= slot;
    }
    return idle;
  }

  private dispatch(): void {
    for (;;) {
      const job = this.queue[0];
      if (job === undefined) return;
      const slot = this.pick(job);
      if (slot === undefined) return;
      this.queue.shift();
      clearTimeout(job.queueTimer);
      job.startedAt = performance.now();
      slot.job = job;
      job.timer = setTimeout(() => this.kill(slot), this.renderTimeoutMs);
      this.post(slot, job);
    }
  }
}

export function createRenderPool(options: RenderPoolOptions = {}): RenderPool {
  return new WorkerPool(options);
}
