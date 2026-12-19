// BLD-21, the relay's half: a job token that has ended or been revoked is refused
// by the relay, the very next request, and a stop reaches the requests already in
// flight (spec §12.2 rule 5).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { abortJob } from '../../src/modules/studio/application/relay/index.ts';
import { ASK, createHarness, errorOf, type Harness } from './support/relay-harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(() => {
  h.provider.setScript({ status: 200 });
  h.provider.onRequest = undefined;
});


describe('BLD-21: the job token at the relay', () => {
  it('refuses a missing, malformed or unknown token, and the provider hears nothing', async () => {
    for (const token of [undefined, '', 'nope', 'jt_00000000-0000-0000-0000-000000000000']) {
      const res = await h.post(token, ASK);
      expect(res.status, String(token)).toBe(401);
      expect(errorOf(res.json()).type).toBe('auth');
      expect(res.headers['www-authenticate']).toBe('Bearer');
      expect((await h.get(token, '/models')).status).toBe(401);
    }
    const raw = await h.app.inject({ method: 'POST', url: '/chat/completions', headers: { authorization: 'Basic abc' }, payload: ASK });
    expect(raw.statusCode).toBe(401);
    expect(h.provider.requests).toHaveLength(0);
  });

  it('a revoked token fails the next request at once, with nothing written', async () => {
    const { token, claims } = await h.newJob();
    expect((await h.post(token, ASK)).status).toBe(200);
    h.verifier.revoke(token);
    const res = await h.post(token, ASK);
    expect(res.status).toBe(401);
    expect(h.provider.requests).toHaveLength(1);
    expect(await h.ledger(claims.storeId)).toHaveLength(1);
    expect((await h.get(token, '/models')).status).toBe(401);
  });

  it('the token is not remembered: every request asks the verifier again', async () => {
    const calls: string[] = [];
    const original = h.verifier.verify.bind(h.verifier);
    h.verifier.verify = (t) => {
      calls.push(t);
      return original(t);
    };
    const { token } = await h.newJob();
    await h.post(token, ASK);
    await h.post(token, ASK);
    expect(calls).toEqual([token, token]);
  });
});

describe('a stop reaches the requests in flight', () => {
  it('abortJob ends a waiting request at once with job_stopped, and closes the provider connection', async () => {
    const { token, claims } = await h.newJob();
    h.provider.setScript({ status: 200, hold: true });
    const closedBefore = h.provider.closedEarly;
    const inFlight = h.post(token, ASK);
    await waitFor(() => h.provider.requests.length === 1);

    expect(h.aborts.abortJob(claims.jobId)).toBe(1);
    const started = Date.now();
    const res = await inFlight;
    expect(Date.now() - started).toBeLessThan(2000);
    expect(res.status).toBe(409);
    expect(errorOf(res.json()).type).toBe('job_stopped');
    await waitFor(() => h.provider.closedEarly === closedBefore + 1);
    // Whatever was spent is counted: the row is settled, not left open.
    expect(await h.ledger(claims.storeId)).toMatchObject([{ status: 'estimated' }]);
  });

  it('aborts a stream that is being passed through', async () => {
    const { token, claims } = await h.newJob();
    h.provider.setScript({ status: 200, stall: true });
    const closedBefore = h.provider.closedEarly;
    const result = await h.relay.complete(token, { ...ASK, stream: true });
    if (result.kind !== 'stream') throw new Error('expected a stream');
    const iterator = result.body[Symbol.asyncIterator]();
    expect((await iterator.next()).done).toBe(false);

    const next = iterator.next();
    expect(h.aborts.abortJob(claims.jobId)).toBe(1);
    await expect(next).rejects.toThrow();
    await waitFor(() => h.provider.closedEarly === closedBefore + 1);
    expect(await h.ledger(claims.storeId)).toMatchObject([{ status: 'estimated', cost: '10000' }]);
  });

  it('aborts a request that is waiting out a 429, and sends nothing more', async () => {
    const slow = await createHarness({}, { blockWaits: true });
    try {
      const job = await slow.newJob();
      slow.provider.setScript({ status: 429 }, { status: 200 });
      const inFlight = slow.post(job.token, ASK);
      await waitFor(() => slow.waits.length === 1);
      expect(slow.aborts.abortJob(job.claims.jobId)).toBe(1);
      expect((await inFlight).status).toBe(409);
      expect(slow.provider.requests).toHaveLength(1);
    } finally {
      await slow.close();
    }
  });

  it('abortJob on a job with nothing in flight is a no-op, and the shared one is exported', () => {
    expect(h.aborts.abortJob('00000000-0000-0000-0000-000000000000')).toBe(0);
    expect(abortJob('00000000-0000-0000-0000-000000000000')).toBe(0);
  });
});

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
