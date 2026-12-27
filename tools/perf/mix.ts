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

/** A visitor's beacon (spec 18.11): a browser name that changes so the hits are of many visitors. */
export function beaconPath(n: number): ReturnType<Target['paths']> {
  const headers = { 'content-type': 'text/plain;charset=UTF-8', 'user-agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Safari/537.36 v/${String(n % 5000)}` };
  return { kind: 'beacon', path: '/_t/h', method: 'POST', body: '{"p":"home","r":"google.com"}', headers };
}

export const beaconPaths = (): Target['paths'] => beaconPath;

/** The m1 mix with the beacon each page view sends after it: half pages, half beacons, so the rate counts both. */
export function visitPaths(products: number = PRODUCTS): Target['paths'] {
  const pages = perfPaths(products);
  return (n) => (n % 2 === 0 ? pages(n / 2) : beaconPath(n));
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
