// The pure parts of the scale-out measurement (tools/perf/scale-plan.ts): spreading requests over instances and finding
// the highest passing step. Always run: no instance, no load.
import { describe, expect, it } from 'vitest';
import { pickPort, type StepResult } from '../../tools/perf/open-loop.ts';
import { distinctPaths, holds, parseCpuGroups, parseSteps, ratio, scaleSteps, searchHighest } from '../../tools/perf/scale-plan.ts';

const step = (rate: number, p95Ms: number, errors = 0): StepResult => ({
  rate,
  seconds: 1,
  sent: rate,
  achievedRps: rate,
  errors,
  statuses: {},
  all: { n: rate, p50Ms: 1, p95Ms, p99Ms: p95Ms, maxMs: p95Ms },
  byKind: {},
  generatorLagMaxMs: 0,
});

/** A server that holds every rate up to `knee` and fails above it. */
const curve = (knee: number) => (rate: number): Promise<StepResult> => Promise.resolve(rate <= knee ? step(rate, 40) : step(rate, 400));

describe('spreading requests over instances', () => {
  it('goes round-robin over the ports, evenly', () => {
    const target = { port: 1, ports: [3001, 3002] };
    const picked = Array.from({ length: 6 }, (_, n) => pickPort(target, n));
    expect(picked).toEqual([3001, 3002, 3001, 3002, 3001, 3002]);
  });

  it('uses the single port when no list is given', () => {
    expect(pickPort({ port: 3000 }, 7)).toBe(3000);
    expect(pickPort({ port: 3000, ports: [] }, 7)).toBe(3000);
  });
});

describe('the step search', () => {
  it('picks the highest rate that held and stops asking above the first failure', async () => {
    const asked: number[] = [];
    const found = await searchHighest([300, 400, 500, 600, 700], (rate) => {
      asked.push(rate);
      return curve(500)(rate);
    });
    expect(found.highest).toBe(500);
    expect(asked).toEqual([300, 400, 500, 600]);
  });

  it('is 0 when even the first step fails, and the top step when none does', async () => {
    expect((await searchHighest([300, 400], curve(100))).highest).toBe(0);
    expect((await searchHighest([300, 400], curve(10_000))).highest).toBe(400);
  });

  it('asks the steps in ascending order whatever order they were given', async () => {
    const asked: number[] = [];
    await searchHighest([500, 300, 400], (rate) => {
      asked.push(rate);
      return Promise.resolve(step(rate, 10));
    });
    expect(asked).toEqual([300, 400, 500]);
  });

  it('counts one error, or a p95 at the limit, as not holding', () => {
    expect(holds(step(100, 149.9))).toBe(true);
    expect(holds(step(100, 150))).toBe(false);
    expect(holds(step(100, 10, 1))).toBe(false);
  });
});

describe('the plan', () => {
  it('parses steps, scales them by the instance count and shares CPUs per instance', () => {
    expect(parseSteps('300, 400,')).toEqual([300, 400]);
    expect(scaleSteps([300, 400], 2)).toEqual([600, 800]);
    expect(parseCpuGroups('2-3;4-5')).toEqual(['2-3', '4-5']);
    expect(parseCpuGroups(undefined)).toEqual([]);
  });

  it('gives the scale-out ratio to two places, 0 when one instance held nothing', () => {
    expect(ratio(500, 950)).toBe(1.9);
    expect(ratio(0, 900)).toBe(0);
  });
});

const threePaths = (n: number) => ({ path: `/p/${String(n % 3)}` });

describe('distinctPaths', () => {
  it('lists each address of a mix once, in the order the mix first asks it', () => {
    expect(distinctPaths(threePaths, 7)).toEqual(['/p/0', '/p/1', '/p/2']);
  });
});
