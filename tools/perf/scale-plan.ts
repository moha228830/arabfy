// The pure parts of the scale-out measurement (scale-out.ts): which steps to try, where the highest passing rate is,
// how CPUs are shared between instances. No processes and no clock here, so unit tests cover them without load.
import { P95_LIMIT_MS_SCALE } from './scale-limits.ts';
import type { StepResult } from './open-loop.ts';

export const parseSteps = (text: string): number[] => text.split(',').map((s) => s.trim()).filter((s) => s !== '').map(Number);

/** The steps of the second phase: the first phase's steps, each times the number of instances (spec 18.1: 2×). */
export const scaleSteps = (steps: readonly number[], instances: number): number[] => steps.map((s) => s * instances);

/** `"2-3;4-5"` is one CPU list per instance; no text means no pinning. */
export const parseCpuGroups = (text: string | undefined): readonly (string | undefined)[] => (text === undefined || text === '' ? [] : text.split(';').map((g) => g.trim()));

/** The spec's bar for a step: no failed request, and p95 under the limit. */
export const holds = (result: Pick<StepResult, 'errors'> & { readonly all: Pick<StepResult['all'], 'p95Ms'> }): boolean => result.errors === 0 && result.all.p95Ms < P95_LIMIT_MS_SCALE;

export interface Search {
  /** The highest rate that held, 0 when even the first step failed. */
  readonly highest: number;
  readonly tried: readonly StepResult[];
}

/** Tries the steps in ascending order and stops at the first that fails: a rate above a failing one is not asked. */
export async function searchHighest(steps: readonly number[], measure: (rate: number) => Promise<StepResult>): Promise<Search> {
  const tried: StepResult[] = [];
  let highest = 0;
  for (const rate of steps.toSorted((a, b) => a - b)) {
    const result = await measure(rate);
    tried.push(result);
    if (!holds(result)) break;
    highest = rate;
  }
  return { highest, tried };
}

/** Every distinct address a mix asks for, in its own order: the pages to put in the cache before measuring "cached pages". */
export function distinctPaths(paths: (n: number) => { readonly path: string }, upTo: number): string[] {
  const seen = new Set<string>();
  for (let n = 0; n < upTo; n += 1) seen.add(paths(n).path);
  return [...seen];
}

export const ratio = (one: number, two: number): number => (one === 0 ? 0 : Math.round((two / one) * 100) / 100);
