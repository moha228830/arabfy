// The reads the editor stands on, on a real database (spec 13.3): a store's latest jobs, the
// account's ledger statement across stores, the versions the merchant is offered with the words of
// the job that made each, and keeping a preview token alive (the one column the app role may now
// change). Everything the compat routes say is read from these.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPreviewTokens, hashPreviewToken } from '../../src/modules/themes/application/preview-token.ts';
import { createPostgresPreviewTokenStore } from '../../src/modules/themes/infra/postgres-preview-tokens.ts';
import { createPostgresUsageStatement } from '../../src/modules/studio/infra/usage/postgres-usage-statement.ts';
import { listVersions, renewPreviewToken } from '../../src/studio-sql.ts';
import { seedVersion } from '../themes/db-seed.ts';
import { addStore, createHarness, HOUR, startJob, type Harness } from './jobs-kit.ts';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.td.drop();
});

describe('recentJobs', () => {
  it('lists the store\'s jobs newest first, only its own, up to the limit', async () => {
    const store = await addStore(h);
    const other = await addStore(h);
    const first = await startJob(h, store, { request: 'الأول' });
    await h.jobs.cancel({ storeId: store, jobId: first.job.id });
    h.clock.advance(1000);
    const second = await startJob(h, store, { request: 'الثاني' });
    await startJob(h, other, { request: 'غريب' });
    const all = await h.jobs.recentJobs({ storeId: store });
    expect(all.map((job) => job.request)).toEqual(['الثاني', 'الأول']);
    expect(all[0]?.id).toBe(second.job.id);
    expect(await h.jobs.recentJobs({ storeId: store, limit: 1 })).toHaveLength(1);
  });
});

describe('the account statement', () => {
  it('reads the account\'s ledger rows over every store, newest first, from an offset', async () => {
    const a = await addStore(h);
    const b = await addStore(h);
    const account = randomUUID();
    const job = randomUUID();
    for (const [store, cost, at] of [[a, 100, '2030-01-01T10:00:00Z'], [b, 250, '2030-01-01T11:00:00Z'], [a, 40, '2030-01-01T12:00:00Z']] as const) {
      await h.td.admin.query(
        `INSERT INTO usage_entries (store_id, id, job_id, account_id, kind, status, estimate_micro_usd, cost_micro_usd, created_at, settled_at)
         VALUES ($1, $2, $3, $4, 'model', 'settled', $5, $5, $6, $6)`,
        [store, randomUUID(), job, account, cost, at],
      );
    }
    const source = createPostgresUsageStatement(h.td.db);
    const rows = await source.rows(account, 0, 10);
    expect(rows.map((row) => row.costMicroUsd)).toEqual([40n, 250n, 100n]);
    expect(rows.map((row) => row.storeId)).toEqual([a, b, a]);
    expect((await source.rows(account, 1, 1)).map((row) => row.costMicroUsd)).toEqual([250n]);
    expect(await source.rows(randomUUID(), 0, 10)).toEqual([]);
  });
});

describe('listVersions', () => {
  it('offers the versions that passed, newest first, and not the ones that failed', async () => {
    const store = await addStore(h);
    await seedVersion(h.td, store, { final: 'failed' });
    const older = await seedVersion(h.td, store, { final: 'superseded' });
    const newer = await seedVersion(h.td, store, { final: 'passed' });

    const rows = await listVersions(h.td.db, store);
    expect(rows.map((row) => row.id)).toEqual([newer, older]);
    expect(rows.map((row) => row.status)).toEqual(['passed', 'superseded']);
    // No job made these two, so they carry no words; what a job's words become is read in the editor's own test.
    expect(rows.map((row) => row.label)).toEqual([undefined, undefined]);
    expect(await listVersions(h.td.db, await addStore(h))).toEqual([]);
  });
});

describe('renewPreviewToken', () => {
  it('pushes the expiry a full lifetime on, only for a live token of that store', async () => {
    const store = await addStore(h);
    const version = await seedVersion(h.td, store, { final: 'passed' });
    const tokens = createPreviewTokens({ store: createPostgresPreviewTokenStore(h.td.db), clock: h.clock });
    const { token } = await tokens.create({ storeId: store, versionId: version });
    const renew = renewPreviewToken(h.td.db, h.clock);
    const expiry = async (): Promise<number> =>
      new Date((await h.td.admin.query<{ expires_at: Date }>('SELECT expires_at FROM preview_tokens WHERE store_id = $1 AND token_hash = $2', [store, hashPreviewToken(token)])).rows[0]?.expires_at ?? 0).getTime();
    const before = await expiry();
    h.clock.advance(HOUR);
    expect(await renew(store, token)).toBe(true);
    expect(await expiry()).toBe(before + HOUR);
    // Another store's token is not there, a made-up one neither, and an expired one is not brought back.
    expect(await renew(await addStore(h), token)).toBe(false);
    expect(await renew(store, '0'.repeat(20))).toBe(false);
    h.clock.advance(3 * HOUR);
    expect(await renew(store, token)).toBe(false);
  });
});
