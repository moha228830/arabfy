// BLD-5: the stop is real. After it, no model request starts (the job's token is
// revoked), the requests in flight at the relay are ended, the engine stops well
// inside 20 seconds, the workshop is gone, and the job is `cancelled` with
// nothing saved and nothing published. The relay here is a stand-in that does
// what the real one does at its door: it checks the job's token with the real
// verifier before it accepts a request, and registers the request so the stop
// can abort it.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BuildEngine, EngineOutcome, EngineRunInput } from '../../src/modules/studio/domain/engine.ts';
import { JOB_LIMITS } from '../../src/modules/studio/domain/job.ts';
import { JobStoppedError } from '../../src/modules/studio/application/relay/index.ts';
import { rawJob, revokedAt } from './jobs-kit.ts';
import { createRunnerKit, type RunnerKit } from './runner-kit.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

let kit: RunnerKit;
beforeAll(async () => {
  kit = await createRunnerKit();
});
afterAll(async () => {
  await kit.close();
});

/** What the relay's door does with one model request. */
class MockRelay {
  accepted = 0;
  refused = 0;
  endedByStop = 0;

  async request(token: string, engineSignal?: AbortSignal): Promise<'ended' | 'refused'> {
    if ((await kit.h.verifier.verify(token)) === undefined) {
      this.refused += 1;
      return 'refused';
    }
    this.accepted += 1;
    const controller = new AbortController();
    const untrack = kit.aborts.track(this.jobIdOf(token), controller);
    try {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 20_000);
        // An engine that is stopped drops its own request, as the real one does with its connection.
        engineSignal?.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve();
        });
        controller.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          if (controller.signal.reason instanceof JobStoppedError) this.endedByStop += 1;
          resolve();
        });
      });
    } finally {
      untrack();
    }
    return 'ended';
  }

  jobId = '';
  private jobIdOf(_token: string): string {
    return this.jobId;
  }
}

/** An engine that keeps asking the model, one request after another, until it is stopped or refused. */
function chattyEngine(relay: MockRelay): BuildEngine {
  return {
    name: 'chatty',
    async run(input: EngineRunInput): Promise<EngineOutcome> {
      relay.jobId = input.jobId;
      while (!input.signal.aborted) {
        if ((await relay.request(input.doors.token, input.signal)) === 'refused') {
          return { kind: 'failed', cause: 'provider', retryable: false, message: 'the relay refused the token (401)' };
        }
      }
      return { kind: 'failed', cause: 'cancelled', retryable: false, message: 'stopped' };
    },
  };
}

async function untilAccepted(relay: MockRelay, count: number): Promise<void> {
  await vi.waitFor(() => expect(relay.accepted).toBeGreaterThanOrEqual(count), { timeout: 30_000, interval: 20 });
}

describe('BLD-5: the stop button', () => {
  it('ends the requests in flight, refuses new ones, stops the engine in time, and leaves nothing behind', async () => {
    const storeId = await kit.store('stop');
    const relay = new MockRelay();
    const runner = kit.runner(chattyEngine(relay));
    const { job, token } = await kit.claimed(storeId);
    const running = runner.run({ storeId, jobId: job.id });
    await untilAccepted(relay, 1);

    const stoppedAt = Date.now();
    const cancelled = await runner.cancel({ storeId, jobId: job.id });
    expect(cancelled.ok).toBe(true);
    const result = await running;
    const took = Date.now() - stoppedAt;

    expect(took).toBeLessThan(JOB_LIMITS.stopWithinMs);
    expect(result).toEqual({ outcome: 'stopped', why: 'cancelled' });
    // The request that was in the air was ended by the stop, not left to finish.
    expect(relay.endedByStop).toBeGreaterThanOrEqual(1);
    // And nothing new starts: the token is revoked, so the door says no.
    const acceptedAtStop = relay.accepted;
    expect(await relay.request(token)).toBe('refused');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(relay.accepted).toBe(acceptedAtStop);

    const row = await rawJob(kit.h, storeId, job.id);
    expect([row.state, row.result_theme_version_id]).toEqual(['cancelled', null]);
    expect((await revokedAt(kit.h, storeId, job.id)).every((r) => r !== null)).toBe(true);
    const versions = await kit.h.td.admin.query('SELECT 1 FROM theme_versions WHERE store_id = $1', [storeId]);
    expect(versions.rowCount).toBe(0);
    expect(await kit.provider.sweep()).toBe(0);
  });

  it('every token the run minted is dead after the stop, not only the creator\'s', async () => {
    const storeId = await kit.store('stop-tokens');
    const relay = new MockRelay();
    let runToken = '';
    const engine = chattyEngine(relay);
    const runner = kit.runner({
      name: 'spy',
      run: (input) => {
        runToken = input.doors.token;
        return engine.run(input);
      },
    });
    const { job } = await kit.claimed(storeId);
    const running = runner.run({ storeId, jobId: job.id });
    await untilAccepted(relay, 1);
    expect(await kit.h.verifier.verify(runToken)).toBeDefined();
    await runner.cancel({ storeId, jobId: job.id });
    await running;
    expect(await kit.h.verifier.verify(runToken)).toBeUndefined();
  });

  it('a stop that arrives from another process reaches the engine through the lease, within a beat', async () => {
    const storeId = await kit.store('stop-remote');
    const relay = new MockRelay();
    const runner = kit.runner(chattyEngine(relay));
    const { job } = await kit.claimed(storeId);
    const running = runner.run({ storeId, jobId: job.id });
    await untilAccepted(relay, 1);
    const stoppedAt = Date.now();
    // Not through the runner: the API process cancels the job in the database and nobody tells this worker.
    expect((await kit.jobs.cancel({ storeId, jobId: job.id })).ok).toBe(true);
    const result = await running;
    expect(Date.now() - stoppedAt).toBeLessThan(JOB_LIMITS.stopWithinMs);
    expect(result.outcome).toBe('stopped');
    expect((await rawJob(kit.h, storeId, job.id)).state).toBe('cancelled');
    expect(await kit.provider.sweep()).toBe(0);
  });

  it('a job that is already over cannot be stopped, and nothing is aborted', async () => {
    const storeId = await kit.store('stop-late');
    const runner = kit.runner({ name: 'quick', run: () => Promise.resolve({ kind: 'failed', cause: 'engine', retryable: false, message: 'broken' }) });
    const { job } = await kit.claimed(storeId);
    await runner.run({ storeId, jobId: job.id });
    expect(await runner.cancel({ storeId, jobId: job.id })).toEqual({ ok: false, reason: 'already_ended' });
  });
});
