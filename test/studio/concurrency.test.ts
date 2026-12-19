// The caps are strict under concurrency: check-and-reserve runs under a per-account
// (and platform) advisory lock, so a cap that fits N estimates admits exactly N of
// any number of simultaneous requests, and the rest never reach the provider.
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { ASK, createHarness, errorOf, usd, type Harness } from './support/relay-harness.ts';

const ESTIMATE = 10_000n;
const open: Harness[] = [];
afterAll(async () => {
  await Promise.all(open.map((h) => h.close()));
});

async function harness(caps: { job: bigint; account: bigint; platform: bigint }): Promise<Harness> {
  const h = await createHarness({
    estimateMicroUsd: ESTIMATE,
    caps: { jobMicroUsd: caps.job, accountMonthlyMicroUsd: caps.account, platformDailyMicroUsd: caps.platform },
  });
  open.push(h);
  return h;
}

describe('strict caps under concurrency', () => {
  it('20 simultaneous requests against a job cap of exactly 5 estimates: 5 reach the provider, 15 name the cap', async () => {
    const h = await harness({ job: 5n * ESTIMATE, account: usd(100), platform: usd(1000) });
    for (let round = 0; round < 4; round += 1) {
      const { token } = await h.newJob();
      h.provider.setScript({ status: 200 });
      const results = await Promise.all(Array.from({ length: 20 }, () => h.post(token, ASK)));
      expect(results.filter((r) => r.status === 200), `round ${String(round)}`).toHaveLength(5);
      const refused = results.filter((r) => r.status === 402);
      expect(refused).toHaveLength(15);
      for (const r of refused) expect(errorOf(r.json())).toMatchObject({ type: 'cost_cap', cap: 'job' });
      expect(h.provider.requests).toHaveLength(5);
    }
  });

  it('simultaneous jobs of one account share the account balance exactly', async () => {
    const h = await harness({ job: usd(2), account: 6n * ESTIMATE, platform: usd(1000) });
    const accountId = randomUUID();
    const jobs = await Promise.all(Array.from({ length: 4 }, () => h.newJob({ accountId })));
    h.provider.setScript({ status: 200 });
    const results = await Promise.all(jobs.flatMap((j) => Array.from({ length: 5 }, () => h.post(j.token, ASK))));
    expect(results.filter((r) => r.status === 200)).toHaveLength(6);
    expect(h.provider.requests).toHaveLength(6);
    for (const r of results.filter((x) => x.status !== 200)) expect(errorOf(r.json()).cap).toBe('account');
  });

  it('the platform daily breaker is exact across accounts too', async () => {
    const h = await harness({ job: usd(2), account: usd(100), platform: 4n * ESTIMATE });
    const jobs = await Promise.all(Array.from({ length: 12 }, () => h.newJob()));
    h.provider.setScript({ status: 200 });
    const results = await Promise.all(jobs.map((j) => h.post(j.token, ASK)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(4);
    expect(h.provider.requests).toHaveLength(4);
    for (const r of results.filter((x) => x.status !== 200)) expect(errorOf(r.json()).cap).toBe('platform');
  });
});
