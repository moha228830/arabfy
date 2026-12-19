// Messages between the pool (main thread) and a render worker. Plain data both
// ways, so they cross by structured clone (spec §11.6).
//
// A theme version never changes, so its files cross to a worker once: the
// pool tracks which versions each worker holds and leaves `files` out of a
// render message when it holds the one asked for. If the worker does not hold
// it after all (it evicted it), it answers `need_files` and the pool sends
// the same render again with the files.
import type { RenderRequest, RenderResult, ThemeSource } from '../../domain/render-types.ts';
import type { LiquidLimits } from './engine.ts';

export interface WorkerConfig {
  /** URL of the module that exports `openStorefrontData`. */
  readonly dataModule: string;
  readonly limits: Partial<LiquidLimits>;
  readonly engineCacheSize: number;
}

/** What `new Worker(..., { workerData })` carries. `extra` is for the data module (tests). */
export interface WorkerData {
  readonly config: WorkerConfig;
  readonly extra: unknown;
}

/** A render request as it crosses to a worker: `files` only when the worker may not have them. */
export type WireRequest = Omit<RenderRequest, 'files'> & { readonly files?: ThemeSource };

export interface RenderMessage {
  readonly type: 'render';
  readonly id: number;
  readonly request: WireRequest;
}

export type FromWorker =
  | { readonly type: 'ready' }
  | { readonly type: 'result'; readonly id: number; readonly result: RenderResult }
  /** The render named a version this worker does not hold and came without its files. */
  | { readonly type: 'need_files'; readonly id: number };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export function isRenderMessage(value: unknown): value is RenderMessage {
  return isObject(value) && value.type === 'render' && typeof value.id === 'number' && isObject(value.request);
}

export function isFromWorker(value: unknown): value is FromWorker {
  if (!isObject(value)) return false;
  if (value.type === 'ready') return true;
  if (value.type === 'need_files') return typeof value.id === 'number';
  return value.type === 'result' && typeof value.id === 'number' && isObject(value.result) && typeof value.result.ok === 'boolean';
}

export function isWorkerData(value: unknown): value is WorkerData {
  return isObject(value) && isObject(value.config) && typeof value.config.dataModule === 'string';
}
