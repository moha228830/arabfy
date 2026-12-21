// Spec 13.2 (audit 7): the monthly AI credit is the plan's. An account the admin set no limit for is capped by the
// credit of its plan (the first plan when it has none), and an admin's own limit still stands first.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPostgresBalance } from '../../src/modules/studio/infra/usage/postgres-balance.ts';
import { createPostgresUsageLimits } from '../../src/modules/studio/infra/usage/postgres-usage-limits.ts';
import { clearLimits, createHarness, setLimit, usd, type Harness } from './support/relay-harness.ts';

let h: Harness;
let limits: Harness['limits'];
beforeAll(async () => {
  h = await createHarness();
  limits = createPostgresUsageLimits(h.td.db, { planCredit: true });
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await clearLimits(h.td);
});

async function account(): Promise<string> {
  const { claims } = await h.newJob();
  return claims.accountId;
}

describe('the plan’s monthly credit', () => {
  it('is the first plan’s for an account that is on no plan yet', async () => {
    expect(await limits.accountMonthly(await account())).toBe(usd(5));
  });

  it('is the credit of the plan the account is on', async () => {
    const id = await account();
    await h.td.admin.query("INSERT INTO accounts (id, email, password_hash, created_at) VALUES ($1, $2, '$argon2id$x', now())", [id, `${id}@example.test`]);
    await h.td.admin.query("INSERT INTO account_plans (account_id, plan_code, started_at) VALUES ($1, 'growth', now())", [id]);
    expect(await limits.accountMonthly(id)).toBe(usd(20));
  });

  it('is an admin’s own limit when there is one, whatever the plan says', async () => {
    const id = await account();
    await setLimit(h.td, 'account_monthly', usd(2), id);
    expect(await limits.accountMonthly(id)).toBe(usd(2));
  });
});

describe('the balance the page shows, in one transaction', () => {
  it('is the plan’s credit less what the month spent, read in one round trip', async () => {
    const { claims } = await h.newJob();
    const balance = createPostgresBalance(h.td.db, h.config.caps, { planCredit: true });
    await h.td.admin.query(
      "INSERT INTO usage_entries (store_id, id, job_id, account_id, kind, status, estimate_micro_usd, cost_micro_usd, created_at, settled_at) VALUES ($1, gen_random_uuid(), $2, $3, 'model', 'settled', 1000000, 1200000, '2026-06-10T10:00:00Z', '2026-06-10T10:00:00Z')",
      [claims.storeId, claims.jobId, claims.accountId],
    );
    expect(await balance(claims.accountId, new Date('2026-06-15T12:00:00Z'))).toEqual({ capMicroUsd: usd(5), spentMicroUsd: usd(1.2), leftMicroUsd: usd(3.8) });
    expect((await balance(claims.accountId, new Date('2026-07-02T12:00:00Z'))).spentMicroUsd).toBe(0n);
  });
});
