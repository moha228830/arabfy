// BLD-18: the cost of a generated image shows in the usage ledger and is deducted
// from the balance. Also the ledger's own rules: a row is pending before the
// provider is called, settled from the provider's cost, settled by estimate when
// stale, and nobody but the ledger can change or delete one.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createImageUsage, settleStaleEntries, usdToMicroUsd } from '../../src/modules/studio/application/usage/index.ts';
import { ASK, asApp, clearLimits, createHarness, seedUsage, setLimit, usd, type Harness } from './support/relay-harness.ts';

let h: Harness;
let images: ReturnType<typeof createImageUsage>;
beforeAll(async () => {
  h = await createHarness();
  images = createImageUsage({ lock: h.lock, ledger: h.usage, spend: h.usage, limits: h.limits, defaults: h.config.caps, clock: h.clock });
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await clearLimits(h.td);
  h.provider.setScript({ status: 200, cost: 0.001 });
  h.provider.onRequest = undefined;
  h.logs.length = 0;
});

describe('BLD-18: an image is in the ledger and comes off the balance', () => {

  it('writes a pending image row, then settles it at the reported cost', async () => {
    const { claims } = await h.newJob();
    const reserved = await images.reserve(claims, usd(0.05));
    expect(reserved.ok).toBe(true);
    if (!reserved.ok) return;
    expect(await h.ledger(claims.storeId)).toMatchObject([{ kind: 'image', status: 'pending', estimate: '50000', cost: null }]);

    expect(await images.settle(reserved.entry, usd(0.04), 'img-1')).toBe(true);
    expect(await h.ledger(claims.storeId)).toMatchObject([{ kind: 'image', status: 'settled', cost: '40000' }]);
    expect(await h.usage.forJob(claims.storeId, claims.jobId)).toBe(usd(0.04));
  });

  it('is deducted from the same balance a model request is stopped by', async () => {
    const { token, claims } = await h.newJob();
    await setLimit(h.td, 'account_monthly', usd(1), claims.accountId);
    const first = await images.reserve(claims, usd(0.6));
    if (!first.ok) throw new Error('first image refused');
    await images.settle(first.entry, usd(0.6));
    expect(await h.usage.forAccountSince(claims.accountId, new Date('2026-06-01T00:00:00Z'))).toBe(usd(0.6));

    // 0.6 of 1.0 spent: both an image and a model request still fit.
    const second = await images.reserve(claims, usd(0.6));
    if (!second.ok) throw new Error('second image refused');
    await images.settle(second.entry, usd(0.6));

    // 1.2 of 1.0: the next image and the next model request are both refused.
    expect(await images.reserve(claims, usd(0.6))).toEqual({ ok: false, cap: 'account' });
    const res = await h.post(token, ASK);
    expect(res.status).toBe(402);
    expect(h.provider.requests).toHaveLength(0);
    expect(await h.ledger(claims.storeId)).toHaveLength(2);
  });

  it('refuses an image when the job cap is reached', async () => {
    const { claims } = await h.newJob();
    await seedUsage(h.td, { ...claims, costMicroUsd: usd(2) });
    expect(await images.reserve(claims, usd(0.05))).toEqual({ ok: false, cap: 'job' });
  });

  it('a failed image settles at zero', async () => {
    const { claims } = await h.newJob();
    const reserved = await images.reserve(claims, usd(0.05));
    if (!reserved.ok) throw new Error('refused');
    await images.fail(reserved.entry);
    expect(await h.ledger(claims.storeId)).toMatchObject([{ status: 'settled', cost: '0' }]);
  });
});

describe('a model request in the ledger', () => {
  it('is a pending row BEFORE the provider is called, then settled from its cost', async () => {
    const { token, claims } = await h.newJob();
    let seenByProvider: Awaited<ReturnType<Harness['ledger']>> = [];
    h.provider.onRequest = async () => {
      seenByProvider = await h.ledger(claims.storeId);
    };
    h.provider.setScript({ status: 200, cost: 0.0123, id: 'gen-abc' });
    expect((await h.post(token, ASK)).status).toBe(200);

    expect(seenByProvider).toMatchObject([{ kind: 'model', status: 'pending', estimate: '10000', cost: null }]);
    expect(await h.ledger(claims.storeId)).toMatchObject([{ kind: 'model', status: 'settled', cost: '12300' }]);
    const stored = await h.td.admin.query<{ provider_id: string; model: string }>('SELECT provider_id, model FROM usage_entries WHERE store_id = $1', [claims.storeId]);
    expect(stored.rows[0]).toEqual({ provider_id: 'gen-abc', model: h.config.model });
  });

  it('settles a stream from the usage in its last chunk', async () => {
    const { token, claims } = await h.newJob();
    h.provider.setScript({ status: 200, cost: 0.003 });
    await h.post(token, { ...ASK, stream: true });
    expect(await h.ledger(claims.storeId)).toMatchObject([{ status: 'settled', cost: '3000' }]);
  });

  it('settles by the estimate when the provider reported no cost', async () => {
    const { token, claims } = await h.newJob();
    h.provider.setScript({ status: 200 });
    await h.post(token, ASK);
    expect(await h.ledger(claims.storeId)).toMatchObject([{ status: 'estimated', cost: '10000' }]);
  });

  it('a stream the client abandons still settles its row', async () => {
    const { token, claims } = await h.newJob();
    h.provider.setScript({ status: 200, stall: true });
    const result = await h.relay.complete(token, { ...ASK, stream: true });
    if (result.kind !== 'stream') throw new Error('expected a stream');
    const iterator = result.body[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.return?.();
    expect(await h.ledger(claims.storeId)).toMatchObject([{ status: 'estimated', cost: '10000' }]);
  });
});

describe('a row not settled within 15 minutes', () => {
  it('is settled by its estimate, and logged; newer and settled rows are left alone', async () => {
    const { claims } = await h.newJob();
    const stale = await seedUsage(h.td, { ...claims, status: 'pending', estimateMicroUsd: 7000n, createdAt: '2026-06-15T11:44:00Z' });
    const recent = await seedUsage(h.td, { ...claims, status: 'pending', estimateMicroUsd: 7000n, createdAt: '2026-06-15T11:50:00Z' });
    const done = await seedUsage(h.td, { ...claims, costMicroUsd: 123n, createdAt: '2026-06-15T10:00:00Z' });

    const settled = await settleStaleEntries({ ledger: h.usage, clock: h.clock, log: (line) => h.logs.push(line) });
    expect(settled.map((e) => e.id)).toEqual([stale]);

    const rows = await h.td.admin.query<{ id: string; status: string; cost: string | null }>(
      'SELECT id, status, cost_micro_usd::text AS cost FROM usage_entries WHERE store_id = $1',
      [claims.storeId],
    );
    const byId = new Map(rows.rows.map((r) => [r.id, r]));
    expect(byId.get(stale)).toMatchObject({ status: 'estimated', cost: '7000' });
    expect(byId.get(recent)).toMatchObject({ status: 'pending', cost: null });
    expect(byId.get(done)).toMatchObject({ status: 'settled', cost: '123' });
    expect(h.logs.filter((l) => l.startsWith('usage.settled_by_estimate'))).toHaveLength(1);
    expect(h.logs.join('\n')).toContain(`entry=${stale}`);

    // Nothing left to do the second time.
    expect(await settleStaleEntries({ ledger: h.usage, clock: h.clock, log: () => undefined })).toEqual([]);
  });
});

describe('the ledger is written by one door', () => {
  it('a settled row can be neither changed nor deleted by the app role', async () => {
    const { claims } = await h.newJob();
    const id = await seedUsage(h.td, { ...claims, costMicroUsd: 500n });
    await asApp(h.td, claims.storeId, async (run) => {
      await expect(run('DELETE FROM usage_entries WHERE id = $1', [id])).rejects.toThrow(/permission denied/);
    });
    await asApp(h.td, claims.storeId, async (run) => {
      await expect(run("UPDATE usage_entries SET cost_micro_usd = 0 WHERE id = $1", [id])).rejects.toThrow(/never changes/);
    });
  });

  it('the app role cannot rewrite what a row was written for', async () => {
    const { claims } = await h.newJob();
    const id = await seedUsage(h.td, { ...claims, status: 'pending', estimateMicroUsd: 5n });
    await asApp(h.td, claims.storeId, async (run) => {
      await expect(run('UPDATE usage_entries SET estimate_micro_usd = 0 WHERE id = $1', [id])).rejects.toThrow(/permission denied/);
    });
    await asApp(h.td, claims.storeId, async (run) => {
      await expect(run('UPDATE usage_entries SET account_id = $2 WHERE id = $1', [id, randomUUID()])).rejects.toThrow(/permission denied/);
    });
  });

  it('a row cannot be pending with a cost, nor settled without one', async () => {
    const { claims } = await h.newJob();
    await expect(
      h.td.admin.query(
        `INSERT INTO usage_entries (store_id, id, job_id, account_id, kind, status, estimate_micro_usd, cost_micro_usd)
         VALUES ($1, $2, $3, $4, 'model', 'pending', 1, 1)`,
        [claims.storeId, randomUUID(), claims.jobId, claims.accountId],
      ),
    ).rejects.toThrow(/usage_entries_settled_check/);
    await expect(
      h.td.admin.query(
        `INSERT INTO usage_entries (store_id, id, job_id, account_id, kind, status, estimate_micro_usd)
         VALUES ($1, $2, $3, $4, 'model', 'settled', 1)`,
        [claims.storeId, randomUUID(), claims.jobId, claims.accountId],
      ),
    ).rejects.toThrow(/usage_entries_settled_check/);
  });

  it("one store cannot see another store's rows", async () => {
    const a = await h.newJob();
    const b = await h.newJob();
    await seedUsage(h.td, { ...a.claims, costMicroUsd: 1n });
    expect(await h.usage.forJob(b.claims.storeId, a.claims.jobId)).toBe(0n);
  });
});

describe('dollars to micro-dollars, without floats', () => {
  it('reads the decimal text of what the provider reports', () => {
    expect(usdToMicroUsd(0.0042)).toBe(4200n);
    expect(usdToMicroUsd(2)).toBe(2_000_000n);
    expect(usdToMicroUsd(0)).toBe(0n);
    expect(usdToMicroUsd(0.123456789)).toBe(123_457n);
    expect(usdToMicroUsd(5e-7)).toBe(1n);
    expect(usdToMicroUsd(4e-7)).toBe(0n);
    expect(usdToMicroUsd(1e-7)).toBe(0n);
    expect(usdToMicroUsd(1.5e-6)).toBe(2n);
    expect(usdToMicroUsd(1e21)).toBe(10n ** 27n);
    expect(usdToMicroUsd(0.07)).toBe(70_000n);
    expect(usdToMicroUsd(1.1)).toBe(1_100_000n);
  });

  it('refuses what is not a cost', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '0.5', null, undefined, {}]) expect(usdToMicroUsd(bad)).toBeUndefined();
  });
});
