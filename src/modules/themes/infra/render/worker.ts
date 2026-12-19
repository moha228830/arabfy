// A render worker (spec §11.6). It opens the store's data for each render and
// always closes it. The pool kills this thread from outside if a render runs
// too long; nothing here relies on the thread surviving.
import { parentPort, workerData } from 'node:worker_threads';
import type { Locale } from '../../domain/contract.ts';
import type { DataSourceRef, RenderResult } from '../../domain/render-types.ts';
import type { OpenedStorefront } from '../data/opened.ts';
import type { ThemeEngine } from './engine.ts';
import { EngineCache, renderWith } from './render-theme.ts';
import { isRenderMessage, isWorkerData, type FromWorker, type WireRequest } from './protocol.ts';
import { isTransientDataError } from './transient.ts';

const port = parentPort;
const init: unknown = workerData;
if (port === null || !isWorkerData(init)) throw new Error('render worker started without its configuration');
const { config } = init;

function isOpened(value: unknown): value is OpenedStorefront {
  return typeof value === 'object' && value !== null && 'data' in value && 'close' in value && typeof value.close === 'function';
}

function asFunction(value: unknown): ((...args: unknown[]) => unknown) | undefined {
  return typeof value === 'function' ? (...args: unknown[]) => Reflect.apply(value, undefined, args) : undefined;
}

function noOpener(module: string): never {
  throw new Error(`${module} does not export openStorefrontData`);
}

const dataModule: unknown = await import(config.dataModule);
const found: unknown = typeof dataModule === 'object' && dataModule !== null && 'openStorefrontData' in dataModule ? dataModule.openStorefrontData : undefined;
const opener = asFunction(found) ?? noOpener(config.dataModule);

async function open(ref: DataSourceRef, locale: Locale): Promise<OpenedStorefront> {
  const opened: unknown = await opener(ref, locale);
  if (!isOpened(opened)) throw new Error('openStorefrontData returned something that is not an open storefront');
  return opened;
}

const engines = new EngineCache(config.engineCacheSize, config.limits);

function send(message: FromWorker): void {
  port?.postMessage(message);
}

async function handle(request: WireRequest, engineOf: () => ThemeEngine): Promise<RenderResult> {
  const start = performance.now();
  let opened: OpenedStorefront | undefined;
  try {
    try {
      opened = await open(request.data, request.locale);
    } catch (error) {
      // Only a failure to open the data is 'data'; renderWith reports its own failures.
      const message = error instanceof Error ? error.message : String(error);
      const failure = isTransientDataError(error) ? { kind: 'data' as const, message, transient: true } : { kind: 'data' as const, message };
      return { ok: false, failure, ms: performance.now() - start };
    }
    return await renderWith(request, opened.data, engineOf);
  } finally {
    // A close that fails must not hide the render's own result.
    await opened?.close().catch(() => undefined);
  }
}

port.on('message', (message: unknown) => {
  if (!isRenderMessage(message)) return;
  const { request, id } = message;
  const { files } = request;
  let engineOf: () => ThemeEngine;
  if (files === undefined) {
    // The pool believes this worker holds the version. If it does not (it evicted it), say so before opening any data.
    const held = engines.find(request.themeVersionId);
    if (held === undefined) {
      send({ type: 'need_files', id });
      return;
    }
    engineOf = () => held;
  } else {
    engineOf = () => engines.get({ ...request, files });
  }
  void handle(request, engineOf).then((result) => send({ type: 'result', id, result }));
});
send({ type: 'ready' });
