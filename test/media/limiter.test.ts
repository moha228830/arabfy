// The two small tools that keep a burst of resizes from starving the server: a
// semaphore with a bounded queue, and a single flight per key.
import { describe, expect, it } from 'vitest';
import { createLimiter, createSingleFlight } from '../../src/modules/media/application/limiter.ts';

const gate = (): { readonly promise: Promise<void>; open(): void } => {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { promise, open: resolve };
};
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

describe('the limiter', () => {
  it('runs at most `concurrent` jobs at once and finishes them all, in order of arrival', async () => {
    const limiter = createLimiter({ concurrent: 2, queue: 10 });
    let running = 0;
    let peak = 0;
    const started: number[] = [];
    const gates = Array.from({ length: 6 }, gate);
    const jobs = gates.map((g, n) =>
      limiter.run(async () => {
        started.push(n);
        running += 1;
        peak = Math.max(peak, running);
        await g.promise;
        running -= 1;
        return n;
      }),
    );
    await tick();
    expect(running).toBe(2);
    expect(started).toEqual([0, 1]);
    for (const g of gates) {
      g.open();
      await tick();
    }
    expect(await Promise.all(jobs)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(peak).toBe(2);
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('refuses a job when the queue is full, and runs the ones already in', async () => {
    const limiter = createLimiter({ concurrent: 1, queue: 2 });
    const hold = gate();
    const running = limiter.run(() => hold.promise.then(() => 'a'));
    const queued = [limiter.run(() => Promise.resolve('b')), limiter.run(() => Promise.resolve('c'))];
    await expect(limiter.run(() => Promise.resolve('d'))).rejects.toMatchObject({ kind: 'unavailable', code: 'media.busy' });
    hold.open();
    expect(await Promise.all([running, ...queued])).toEqual(['a', 'b', 'c']);
    // Room again once the line has drained.
    expect(await limiter.run(() => Promise.resolve('e'))).toBe('e');
  });

  it('frees its place when a job fails, so one failure never blocks the line', async () => {
    const limiter = createLimiter({ concurrent: 1, queue: 5 });
    const bad = limiter.run(() => Promise.reject(new Error('boom')));
    const good = limiter.run(() => Promise.resolve('ok'));
    await expect(bad).rejects.toThrow('boom');
    expect(await good).toBe('ok');
    expect(limiter.snapshot()).toEqual({ running: 0, waiting: 0 });
  });
});

describe('the single flight', () => {
  it('shares one run among callers of the same key, and starts a new one after it ends', async () => {
    const flight = createSingleFlight<string>();
    let runs = 0;
    const hold = gate();
    const work = async (): Promise<string> => {
      runs += 1;
      await hold.promise;
      return `run ${runs}`;
    };
    const calls = [flight.run('k', work), flight.run('k', work), flight.run('k', work)];
    const other = flight.run('other', () => Promise.resolve('x'));
    hold.open();
    expect(await Promise.all(calls)).toEqual(['run 1', 'run 1', 'run 1']);
    expect(await other).toBe('x');
    expect(await flight.run('k', work)).toBe('run 2');
  });

  it('shares a failure with everyone waiting, and forgets it after', async () => {
    const flight = createSingleFlight<string>();
    let runs = 0;
    const work = (): Promise<string> => {
      runs += 1;
      return runs === 1 ? Promise.reject(new Error('first')) : Promise.resolve('fine');
    };
    const calls = [flight.run('k', work), flight.run('k', work)];
    await expect(calls[0]).rejects.toThrow('first');
    await expect(calls[1]).rejects.toThrow('first');
    expect(await flight.run('k', work)).toBe('fine');
  });
});
