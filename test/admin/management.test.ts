// What the admin does across stores (spec 13.5): find and read a store, let it appear, suspend it
// with a reason and lift that; the sign-up list; the "اطلب متجرك" requests; build jobs and what
// they cost; the daily cap; the audit log; the health. Every door refuses a non-admin first.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdminRig, merchantStore, signInAdmin, MINUTE, type AdminRig, type SignedIn } from './kit.ts';

let rig: AdminRig;
let admin: SignedIn;
const principal = () => admin.account.principal;
const sql = (text: string, values: unknown[] = []) => rig.stores.td.admin.query(text, values);

beforeAll(async () => {
  rig = await createAdminRig();
  admin = await signInAdmin(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

describe('stores', () => {
  it('finds a store by a part of its name, subdomain or owner, and by status', async () => {
    const made = await merchantStore(rig);
    const found = await rig.admin.searchStores(principal(), { q: made.store.subdomain });
    expect(found.items.map((s) => s.id)).toEqual([made.store.id]);
    expect(found.items[0]).toMatchObject({ status: 'pending_review', name: made.store.name });
    const pending = await rig.admin.searchStores(principal(), { status: 'pending_review', limit: 100 });
    expect(pending.items.some((s) => s.id === made.store.id)).toBe(true);
    expect(pending.items.every((s) => s.status === 'pending_review')).toBe(true);
    expect((await rig.admin.searchStores(principal(), { q: 'no-such-store-anywhere' })).items).toEqual([]);
  });

  it('pages, and refuses a page that is too big', async () => {
    await merchantStore(rig);
    await merchantStore(rig);
    const page = await rig.admin.searchStores(principal(), { limit: 1, offset: 0 });
    expect(page.items).toHaveLength(1);
    expect(page.total).toBeGreaterThan(1);
    await expect(rig.admin.searchStores(principal(), { limit: 101 })).rejects.toMatchObject({ code: 'admin.page_invalid' });
    await expect(rig.admin.searchStores(principal(), { offset: -1 })).rejects.toMatchObject({ code: 'admin.page_invalid' });
  });

  it('reads one store, and says not found for one that is not', async () => {
    const made = await merchantStore(rig);
    const detail = await rig.admin.storeDetail(principal(), made.store.id);
    expect(detail).toMatchObject({ id: made.store.id, status: 'pending_review', ownerEmailConfirmed: true, members: 1 });
    await expect(rig.admin.storeDetail(principal(), randomUUID())).rejects.toMatchObject({ code: 'store.not_found' });
    await expect(rig.admin.storeDetail(principal(), 'not-an-id')).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('reads whether the owner paused the store', async () => {
    const made = await merchantStore(rig);
    expect((await rig.admin.storeDetail(principal(), made.store.id)).pausedAt).toBeUndefined();
    await sql('UPDATE stores SET paused_at = now() WHERE id = $1', [made.store.id]);
    expect((await rig.admin.storeDetail(principal(), made.store.id)).pausedAt).toBeInstanceOf(Date);
  });

  it('approves pending_review into active, and the audit log says who', async () => {
    const made = await merchantStore(rig);
    expect((await rig.admin.approveStore(principal(), made.store.id)).status).toBe('active');
    const log = await rig.admin.auditLog(principal(), { storeId: made.store.id, limit: 100 });
    expect(log.items.some((row) => row.actorKind === 'platform_admin' && row.actorId === admin.account.accountId && row.action.includes('approve'))).toBe(true);
  });

  it('suspends with a reason, shows the reason, and reinstates', async () => {
    const made = await merchantStore(rig, true);
    await expect(rig.admin.suspendStore(principal(), made.store.id, { reason: '' })).rejects.toMatchObject({ kind: 'invalid' });
    expect((await rig.admin.suspendStore(principal(), made.store.id, { reason: 'chargebacks reported' })).status).toBe('suspended');
    expect((await rig.admin.storeDetail(principal(), made.store.id)).suspensionReason).toBe('chargebacks reported');
    expect((await rig.admin.reinstateStore(principal(), made.store.id)).status).toBe('active');
  });

  it('refuses every door to a merchant, to nobody, and to an admin who was demoted', async () => {
    const made = await merchantStore(rig, true);
    for (const who of [made.owner, undefined]) {
      await expect(rig.admin.searchStores(who, {})).rejects.toMatchObject({ kind: expect.stringMatching(/forbidden|unauthenticated/u) });
      await expect(rig.admin.suspendStore(who, made.store.id, { reason: 'because' })).rejects.toBeDefined();
      await expect(rig.admin.auditLog(who, {})).rejects.toBeDefined();
      await expect(rig.admin.setDailyCap(who, 1n)).rejects.toBeDefined();
      await expect(rig.admin.allowedEmails(who)).rejects.toBeDefined();
    }
    const gone = await signInAdmin(rig);
    await sql('UPDATE accounts SET is_platform_admin = false WHERE id = $1', [gone.account.accountId]);
    await expect(rig.admin.searchStores(gone.account.principal, {})).rejects.toBeDefined();
  });
});

describe('the sign-up list', () => {
  it('adds, lists and removes an address', async () => {
    const email = `friend-${randomUUID().slice(0, 6)}@example.com`;
    await rig.admin.allowEmail(principal(), email);
    expect(await rig.admin.allowedEmails(principal())).toContain(email);
    await rig.admin.disallowEmail(principal(), email);
    expect(await rig.admin.allowedEmails(principal())).not.toContain(email);
  });
});

async function request(phone: string): Promise<string> {
  const id = randomUUID();
  await sql(`INSERT INTO service_requests (id, kind, source, name, phone, need, created_at, updated_at) VALUES ($1, 'quote', 'test', 'Sara', $2, 'I need a shop for flowers', now(), now())`, [id, phone]);
  return id;
}

describe('service requests', () => {

  it('lists them by status and marks one replied, then closed', async () => {
    const id = await request('+966500000001');
    const pending = await rig.admin.serviceRequests(principal(), { status: 'pending', limit: 100 });
    expect(pending.items.find((r) => r.id === id)).toMatchObject({ status: 'pending', phone: '+966500000001', kind: 'quote' });
    await rig.admin.markRequest(principal(), id, 'replied');
    expect((await rig.admin.serviceRequests(principal(), { status: 'replied', limit: 100 })).items.some((r) => r.id === id)).toBe(true);
    await rig.admin.markRequest(principal(), id, 'closed');
    expect((await rig.admin.serviceRequests(principal(), { status: 'pending', limit: 100 })).items.some((r) => r.id === id)).toBe(false);
  });

  it('refuses a status that does not exist and a request that is not there', async () => {
    const id = await request('+966500000002');
    // @ts-expect-error a status the type does not allow, as a hand-made request could send it
    await expect(rig.admin.markRequest(principal(), id, 'deleted')).rejects.toMatchObject({ code: 'admin.status_invalid' });
    await expect(rig.admin.markRequest(principal(), randomUUID(), 'closed')).rejects.toMatchObject({ code: 'admin.request_not_found' });
    await expect(rig.admin.markRequest(principal(), 'nope', 'closed')).rejects.toMatchObject({ code: 'admin.request_not_found' });
  });
});

describe('build jobs, usage and the daily cap', () => {
  it('lists a store\'s jobs with what they cost, and sums the platform\'s day', async () => {
    const made = await merchantStore(rig, true);
    const job = randomUUID();
    const now = rig.stores.clock.now();
    await sql(`INSERT INTO build_jobs (store_id, id, account_id, kind, request, created_at, state_since) VALUES ($1, $2, $3, 'edit', 'x', $4, $4)`, [made.store.id, job, made.owner.id, now]);
    await sql(
      `INSERT INTO usage_entries (store_id, id, job_id, account_id, kind, status, estimate_micro_usd, cost_micro_usd, created_at, settled_at) VALUES ($1, $2, $3, $4, 'model', 'settled', 700, 700, $5, $5)`,
      [made.store.id, randomUUID(), job, made.owner.id, now],
    );
    const jobs = await rig.admin.buildJobs(principal(), { storeId: made.store.id });
    expect(jobs.items).toHaveLength(1);
    expect(jobs.items[0]).toMatchObject({ id: job, kind: 'edit', storeName: made.store.name, costMicroUsd: '700' });
    expect(BigInt((await rig.admin.usage(principal())).todayMicroUsd)).toBeGreaterThanOrEqual(700n);
    expect((await rig.admin.usage(principal())).topAccounts.some((a) => a.accountId === made.owner.id)).toBe(true);
    expect((await rig.admin.buildJobs(principal(), { storeId: made.store.id, state: 'nothing_has_this_state' })).items).toEqual([]);
  });

  it('sets the cap, shows it, and refuses a negative or absurd one', async () => {
    await rig.admin.setDailyCap(principal(), 5_000_000n);
    expect((await rig.admin.usage(principal())).dailyLimitMicroUsd).toBe('5000000');
    await expect(rig.admin.setDailyCap(principal(), -1n)).rejects.toMatchObject({ code: 'admin.cap_invalid' });
    await expect(rig.admin.setDailyCap(principal(), 10n ** 13n)).rejects.toMatchObject({ code: 'admin.cap_invalid' });
  });
});

describe('audit and health', () => {
  it('filters the audit log by action and by actor kind, across stores and the platform', async () => {
    const made = await merchantStore(rig);
    await rig.admin.approveStore(principal(), made.store.id);
    const byKind = await rig.admin.auditLog(principal(), { actorKind: 'platform_admin', limit: 100 });
    expect(byKind.items.length).toBeGreaterThan(0);
    expect(byKind.items.every((row) => row.actorKind === 'platform_admin')).toBe(true);
    const none = await rig.admin.auditLog(principal(), { action: 'no.such.action' });
    expect(none.items).toEqual([]);
  });

  it('says the database is up and counts what waits', async () => {
    rig.stores.clock.advance(MINUTE);
    const health = await rig.admin.health(principal());
    expect(health.database).toBe('ok');
    expect(health.outbox.pending).toBeGreaterThanOrEqual(0);
    expect(health.jobs).toEqual({ queued: expect.any(Number), running: expect.any(Number), failedLastDay: expect.any(Number) });
    expect(health.requests.pending).toBeGreaterThanOrEqual(0);
  });
});

describe('the first admin (promote-cli)', () => {
  it('sets and clears the flag as the operator, writes an audit line, and kills the sessions when revoked', async () => {
    const { setPlatformAdmin } = await import('../../src/modules/admin/infra/promote-cli.ts');
    const signed = await signInAdmin(rig);
    const now = rig.stores.clock.now();
    expect(await setPlatformAdmin(rig.stores.td.admin, 'nobody-at-all@example.com', true, now)).toBe(false);
    expect(await setPlatformAdmin(rig.stores.td.admin, signed.account.email.toUpperCase(), false, now)).toBe(true);
    expect((await sql('SELECT is_platform_admin FROM accounts WHERE id = $1', [signed.account.accountId])).rows).toEqual([{ is_platform_admin: false }]);
    expect(await rig.admin.sessions.find(signed.sessionToken)).toBeUndefined();
    expect((await sql(`SELECT action FROM account_audit_log WHERE actor_id = $1 AND action = 'admin.revoked'`, [signed.account.accountId])).rows).toHaveLength(1);
    expect(await setPlatformAdmin(rig.stores.td.admin, signed.account.email, true, now)).toBe(true);
  });
});
