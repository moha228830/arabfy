// BLD-6, the relay's half: a provider that answers 429 and then succeeds does not
// fail the request; one that answers 429 every time yields a typed error the
// engine can read, after up to 3 sends within 25 seconds, honouring Retry-After.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { providerRetryWait, retryAfterMs } from '../../src/modules/studio/application/relay/index.ts';
import { ASK, createHarness, errorOf, type Harness } from './support/relay-harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(() => {
  h.waits.length = 0;
});


describe('BLD-6: a busy provider', () => {
  it('429 then 200: the request succeeds, after one wait', async () => {
    const { token, claims } = await h.newJob();
    h.provider.setScript({ status: 429 }, { status: 200, cost: 0.002 });
    const res = await h.post(token, ASK);
    expect(res.status).toBe(200);
    expect(h.provider.requests).toHaveLength(2);
    expect(h.waits).toEqual([2000]);
    // One request, one row, settled from the provider's cost.
    expect(await h.ledger(claims.storeId)).toMatchObject([{ status: 'settled', cost: '2000' }]);
  });

  it('503 then 200 succeeds too', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 503 }, { status: 200 });
    expect((await h.post(token, ASK)).status).toBe(200);
    expect(h.provider.requests).toHaveLength(2);
  });

  it('always 429: three sends, then a typed rate_limited error', async () => {
    const { token, claims } = await h.newJob();
    h.provider.setScript({ status: 429 });
    const res = await h.post(token, ASK);
    expect(res.status).toBe(429);
    expect(errorOf(res.json())).toEqual({ type: 'rate_limited', retryable: true, code: 'rate_limited', message: expect.any(String) });
    expect(h.provider.requests).toHaveLength(3);
    expect(h.waits).toEqual([2000, 4000]);
    // The refused request cost nothing, and its row says why.
    expect(await h.ledger(claims.storeId)).toMatchObject([{ status: 'settled', cost: '0', error_kind: 'rate_limited' }]);
  });

  it('honours Retry-After, and does not wait past 25 seconds in all', async () => {
    const a = await h.newJob();
    h.provider.setScript({ status: 429, retryAfter: '3' }, { status: 200 });
    expect((await h.post(a.token, ASK)).status).toBe(200);
    expect(h.waits).toEqual([3000]);

    h.waits.length = 0;
    const b = await h.newJob();
    h.provider.setScript({ status: 429, retryAfter: '30' }, { status: 200 });
    const res = await h.post(b.token, ASK);
    expect(res.status).toBe(429);
    expect(h.provider.requests).toHaveLength(1);
    expect(h.waits).toEqual([]);
  });

  it('does not repeat what would only fail again, and types each failure', async () => {
    const cases: [number, string, boolean][] = [
      [400, 'bad_request', false],
      [401, 'auth', false],
      [402, 'auth', false],
      [500, 'unavailable', true],
      [418, 'bad_request', false],
    ];
    for (const [status, type, retryable] of cases) {
      const { token } = await h.newJob();
      h.provider.setScript({ status });
      const res = await h.post(token, ASK);
      expect(errorOf(res.json()), String(status)).toMatchObject({ type, retryable });
      expect(h.provider.requests, String(status)).toHaveLength(1);
    }
  });

  it('a provider that is not there is `unavailable`, and costs nothing', async () => {
    const dead = await createHarness({}, { providerBaseUrl: 'http://127.0.0.1:1' });
    try {
      const { token, claims } = await dead.newJob();
      const res = await dead.post(token, ASK);
      expect(res.status).toBe(503);
      expect(errorOf(res.json()).type).toBe('unavailable');
      expect(await dead.ledger(claims.storeId)).toMatchObject([{ status: 'settled', cost: '0', error_kind: 'unavailable' }]);
    } finally {
      await dead.close();
    }
  });
});

describe('the retry policy, ported from nobel', () => {
  const base = { sent: 1, waitedMs: 0, retryAfter: undefined, now: 0, random: 0 };
  it('retries only 429 and 503', () => {
    expect(providerRetryWait({ ...base, status: 429 })).toBe(2000);
    expect(providerRetryWait({ ...base, status: 503 })).toBe(2000);
    for (const status of [400, 401, 500, 502, 504]) expect(providerRetryWait({ ...base, status })).toBeUndefined();
  });
  it('stops after 3 sends and doubles the wait', () => {
    expect(providerRetryWait({ ...base, status: 429, sent: 2, waitedMs: 2000 })).toBe(4000);
    expect(providerRetryWait({ ...base, status: 429, sent: 3, waitedMs: 6000 })).toBeUndefined();
  });
  it('reads Retry-After as seconds or as a date', () => {
    expect(retryAfterMs('7', 0)).toBe(7000);
    expect(retryAfterMs('Wed, 21 Oct 2026 07:28:10 GMT', Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'))).toBe(10_000);
    expect(retryAfterMs('soon', 0)).toBeUndefined();
    expect(retryAfterMs('-5', 0)).toBeUndefined();
    expect(retryAfterMs(undefined, 0)).toBeUndefined();
  });
});
