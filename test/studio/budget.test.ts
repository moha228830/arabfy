// BLD-17: reaching the job cap, the account's monthly balance or the platform's
// daily breaker stops the NEXT request before it is sent. Every refusal is proven
// by the mock provider having seen nothing.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MICRO_USD_PER_USD } from '../../src/modules/studio/domain/usage.ts';
import { ASK, clearLimits, createHarness, errorOf, seedUsage, setLimit, usd, type Harness } from './support/relay-harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await clearLimits(h.td);
  await h.td.admin.query('DELETE FROM usage_entries');
  h.provider.setScript({ status: 200, cost: 0.001 });
});


describe('BLD-17: the job cap (default 2 USD)', () => {
  it('the request after the one that reached the cap is refused, unsent', async () => {
    const { token, claims } = await h.newJob();
    h.provider.setScript({ status: 200, cost: 2 });
    expect((await h.post(token, ASK)).status).toBe(200);
    expect(h.provider.requests).toHaveLength(1);

    const res = await h.post(token, ASK);
    expect(res.status).toBe(402);
    expect(errorOf(res.json())).toMatchObject({ type: 'cost_cap', code: 'job_cap_reached', cap: 'job', retryable: false });
    expect(h.provider.requests).toHaveLength(1);
    // The refusal wrote no row.
    expect(await h.ledger(claims.storeId)).toHaveLength(1);
  });

  it('a request still in flight counts at its estimate', async () => {
    const { token, claims } = await h.newJob();
    await seedUsage(h.td, { ...claims, status: 'pending', estimateMicroUsd: 2n * MICRO_USD_PER_USD });
    const res = await h.post(token, ASK);
    expect(res.status).toBe(402);
    expect(errorOf(res.json()).cap).toBe('job');
    expect(h.provider.requests).toHaveLength(0);
  });

  it('under the cap, requests go through; another job is not affected', async () => {
    const full = await h.newJob();
    await seedUsage(h.td, { ...full.claims, costMicroUsd: usd(2) });
    const fresh = await h.newJob({ storeId: full.claims.storeId, accountId: full.claims.accountId });
    expect((await h.post(full.token, ASK)).status).toBe(402);
    expect((await h.post(fresh.token, ASK)).status).toBe(200);
    expect(h.provider.requests).toHaveLength(1);
  });
});

describe('BLD-17: the account balance for the month (UTC)', () => {
  it('adds up the account across its stores, and refuses a new job of any of them', async () => {
    const accountId = (await h.newJob()).claims.accountId;
    await setLimit(h.td, 'account_monthly', usd(1), accountId);
    const a = await h.newJob({ accountId });
    const b = await h.newJob({ accountId });
    expect(a.claims.storeId).not.toBe(b.claims.storeId);
    await seedUsage(h.td, { ...a.claims, costMicroUsd: usd(1) });

    const res = await h.post(b.token, ASK);
    expect(res.status).toBe(402);
    expect(errorOf(res.json())).toMatchObject({ type: 'cost_cap', code: 'account_cap_reached', cap: 'account' });
    expect(h.provider.requests).toHaveLength(0);
  });

  it('does not count last month, nor another account', async () => {
    const accountId = (await h.newJob()).claims.accountId;
    await setLimit(h.td, 'account_monthly', usd(1), accountId);
    const mine = await h.newJob({ accountId });
    await seedUsage(h.td, { ...mine.claims, jobId: randomUUID(), costMicroUsd: usd(50), createdAt: '2026-05-31T23:59:59Z' });
    const other = await h.newJob();
    await seedUsage(h.td, { ...other.claims, costMicroUsd: usd(50) });
    expect((await h.post(mine.token, ASK)).status).toBe(200);
  });

  it('falls back to the configured default when no balance was set', async () => {
    const small = await createHarness({ caps: { jobMicroUsd: usd(2), accountMonthlyMicroUsd: usd(1), platformDailyMicroUsd: usd(100) } });
    try {
      const { claims } = await small.newJob();
      await seedUsage(small.td, { ...claims, costMicroUsd: usd(1) });
      const other = await small.newJob({ accountId: claims.accountId });
      const res = await small.post(other.token, ASK);
      expect(res.status).toBe(402);
      expect(errorOf(res.json()).cap).toBe('account');
      expect(small.provider.requests).toHaveLength(0);
    } finally {
      await small.close();
    }
  });
});

describe('BLD-17: the platform daily breaker', () => {
  it('stops every job of every account once today is at the limit', async () => {
    await setLimit(h.td, 'platform_daily', usd(3));
    const spender = await h.newJob();
    await seedUsage(h.td, { ...spender.claims, costMicroUsd: usd(3) });

    const stranger = await h.newJob();
    const res = await h.post(stranger.token, ASK);
    expect(res.status).toBe(402);
    expect(errorOf(res.json())).toMatchObject({ type: 'cost_cap', code: 'platform_cap_reached', cap: 'platform' });
    expect(h.provider.requests).toHaveLength(0);

    // Raising the breaker lets work resume.
    await setLimit(h.td, 'platform_daily', usd(4));
    expect((await h.post(stranger.token, ASK)).status).toBe(200);
  });

  it('does not count yesterday', async () => {
    await setLimit(h.td, 'platform_daily', usd(3));
    const spender = await h.newJob();
    await seedUsage(h.td, { ...spender.claims, costMicroUsd: usd(30), createdAt: '2026-06-14T23:59:59Z' });
    const next = await h.newJob();
    expect((await h.post(next.token, ASK)).status).toBe(200);
  });
});

describe('the 150 model requests of a job', () => {
  it('the 151st is refused unsent, and the 150th is allowed', async () => {
    const { token, claims } = await h.newJob();
    for (let i = 0; i < 149; i += 1) await seedUsage(h.td, { ...claims });
    expect((await h.post(token, ASK)).status).toBe(200);
    expect(h.provider.requests).toHaveLength(1);

    const res = await h.post(token, ASK);
    expect(res.status).toBe(402);
    expect(errorOf(res.json())).toMatchObject({ type: 'request_limit', retryable: false });
    expect(h.provider.requests).toHaveLength(1);
  });

  it('images do not count as model requests', async () => {
    const { token, claims } = await h.newJob();
    for (let i = 0; i < 150; i += 1) await seedUsage(h.td, { ...claims, kind: 'image' });
    expect((await h.post(token, ASK)).status).toBe(200);
  });
});
