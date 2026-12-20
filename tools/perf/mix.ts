// What the m1 measurement asks for, shared by the load generator's command
// line and the perf test: the page mix, the machine description and the pass rule.
import { availableParallelism, cpus, totalmem } from 'node:os';
import type { StepResult, Target } from './open-loop.ts';

export const PRODUCTS = 500;
export const P95_LIMIT_MS = 200;
export const PERF_HOST_HEADER = 'perf-shop.stores.localhost';

/** A third each of home, collection page and product page. */
export function perfPaths(products: number = PRODUCTS): Target['paths'] {
  return (n) => {
    const pick = n % 3;
    if (pick === 0) return { kind: 'index', path: '/' };
    if (pick === 1) return { kind: 'collection', path: `/collections/perfumes?page=${1 + (n % 42)}` };
    return { kind: 'product', path: `/products/product-${1 + ((n * 7) % products)}` };
  };
}

/** Product pages only, each request a different one, so nothing a cache could keep answers it. */
export function productPaths(products: number = PRODUCTS): Target['paths'] {
  return (n) => ({ kind: 'product', path: `/products/product-${1 + ((n * 7) % products)}` });
}

export function machineInfo(): Record<string, unknown> {
  return {
    cpuModel: cpus()[0]?.model ?? 'unknown',
    cpuCount: cpus().length,
    availableParallelism: availableParallelism(),
    memoryGiB: Math.round((totalmem() / 2 ** 30) * 10) / 10,
    node: process.version,
    os: process.platform,
  };
}

/** The spec's bar: p95 under the limit and not one failed request. */
export const passes = (result: StepResult): boolean => result.errors === 0 && result.all.p95Ms < P95_LIMIT_MS;
