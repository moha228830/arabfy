// SCL-8 (spec 18.1): two workers on one database run each periodic job once per interval, a stopped holder hands its
// jobs over when its lease runs out, and a `web` process runs none.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listenerPlans, loadConfig } from '../../src/config.ts';
import { composeBackground, type Background, type BackgroundInput } from '../../src/compose/background.ts';
import { systemClock } from '../../src/kernel/clock.ts';
import { createJobLeases, type JobLeases } from '../../src/kernel/job-leases.ts';
import { startApplication, type Application } from '../../src/main.ts';
import { testProviders } from '../support/provider-calls.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const SLOW = 3_600_000;
const SAVED_DATABASE = process.env['PGDATABASE'];
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let td: TestDatabase;
beforeAll(async () => {
  td = await createTestDatabase();
  process.env['PGDATABASE'] = td.name;
});
afterAll(async () => {
  if (SAVED_DATABASE === undefined) delete process.env['PGDATABASE'];
  else process.env['PGDATABASE'] = SAVED_DATABASE;
  await td.drop();
});

function workers(): readonly [JobLeases, JobLeases] {
  return [createJobLeases({ db: td.db, holder: 'a' }), createJobLeases({ db: td.db, holder: 'b' })];
}

describe('the lease of one job', () => {

  it('runs the job on one worker while the other finds it taken', async () => {
    const [a, b] = workers();
    const gate = Promise.withResolvers<void>();
    const running = a.runLeased('lease_one', 5000, () => gate.promise);
    await sleep(100);
    expect(await b.runLeased('lease_one', 5000, () => Promise.resolve())).toBe(false);
    gate.resolve();
    expect(await running).toBe(true);
  });

  it('keeps the job for the rest of its interval after it ends, for either worker', async () => {
    const [a, b] = workers();
    expect(await a.runLeased('lease_spacing', 600, () => Promise.resolve())).toBe(true);
    expect(await b.runLeased('lease_spacing', 600, () => Promise.resolve())).toBe(false);
    expect(await a.runLeased('lease_spacing', 600, () => Promise.resolve())).toBe(false);
    await sleep(700);
    expect(await b.runLeased('lease_spacing', 600, () => Promise.resolve())).toBe(true);
  });

  it('keeps the lease with a heartbeat while a job runs longer than its interval', async () => {
    const [a, b] = workers();
    const long = a.runLeased('lease_long', 300, () => sleep(1200));
    await sleep(200);
    for (let waited = 200; waited < 1000; waited += 200) {
      expect(await b.runLeased('lease_long', 300, () => Promise.resolve())).toBe(false);
      await sleep(200);
    }
    await long;
  });

  it('hands the job to the other worker when its holder dies mid-run, after the lease runs out', async () => {
    const [a, b] = workers();
    // The holder's process is gone: its task never ends and nothing renews the lease (the heartbeat is cancelled).
    const dead = createJobLeases({ db: td.db, holder: 'dead', heartbeatMs: SLOW });
    void dead.runLeased('lease_dead', 400, () => new Promise<never>(() => undefined));
    // Wait until the dead holder has the row, rather than guessing how long taking it lasts.
    await expect.poll(async () => (await td.admin.query("SELECT holder FROM job_leases WHERE name = 'lease_dead'")).rows[0]?.holder).toBe('dead');
    expect(await a.runLeased('lease_dead', 400, () => Promise.resolve())).toBe(false);
    await sleep(500);
    expect(await b.runLeased('lease_dead', 400, () => Promise.resolve())).toBe(true);
  });

  it('frees the job for the next interval when the task throws', async () => {
    const [a, b] = workers();
    await expect(a.runLeased('lease_throw', 300, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await sleep(350);
    expect(await b.runLeased('lease_throw', 300, () => Promise.resolve())).toBe(true);
  });
});

function counted(): { calls: () => number; input: BackgroundInput } {
  let calls = 0;
  const input: BackgroundInput = {
    config: loadConfig({}),
    db: td.db,
    clock: systemClock,
    stores: { deleteClosedStores: () => Promise.resolve([]) },
    orders: {
      expireDue: () => {
        calls += 1;
        return Promise.resolve({ expired: 0 });
      },
    },
    checkout: { sweepIdleCarts: () => Promise.resolve({ stores: 0, carts: 0 }) },
    live: { sweep: () => Promise.resolve(0) },
    providers: testProviders(),
    intervals: { dispatchMs: SLOW, workerMs: SLOW, expireMs: 500, buildSuccessMs: SLOW, liveSweepMs: SLOW, retentionMs: SLOW, retentionFirstMs: SLOW },
  };
  return { calls: () => calls, input };
}

describe('two workers on one database', () => {
  const started: Background[] = [];
  afterEach(async () => {
    await Promise.all(started.splice(0).map((background) => background.halt()));
    await td.admin.query('DELETE FROM job_leases');
  });

  it('run a periodic job once per interval between them, not once each', async () => {
    const total = counted();
    const firstWorker = composeBackground(total.input);
    const secondWorker = composeBackground(total.input);
    started.push(firstWorker, secondWorker);
    firstWorker.begin();
    secondWorker.begin();
    await sleep(2300);
    // Alone a worker would run at 0.5, 1.0, 1.5 and 2.0 seconds; two without leases would run eight times.
    expect(total.calls()).toBeGreaterThanOrEqual(3);
    expect(total.calls()).toBeLessThanOrEqual(5);
  });

  it('go on when one of them stops: the other takes the job over', async () => {
    const shared = counted();
    const stopping = composeBackground(shared.input);
    const staying = composeBackground(shared.input);
    started.push(staying);
    stopping.begin();
    staying.begin();
    await sleep(700);
    await stopping.halt();
    const before = shared.calls();
    await sleep(1800);
    expect(shared.calls() - before).toBeGreaterThanOrEqual(2);
  });

  it('are not needed for a `web` process, which runs no job at all', async () => {
    const shared = counted();
    const web = composeBackground({ ...shared.input, config: loadConfig({ ARABFY_ROLE: 'web' }) });
    started.push(web);
    web.begin();
    await sleep(1300);
    expect(shared.calls()).toBe(0);
    expect((await td.admin.query('SELECT 1 FROM job_leases')).rowCount).toBe(0);
  });
});

describe('the role decides what a process starts', () => {
  it('opens only the two public listeners on `web`, and none of them on `worker`', () => {
    const studio = { OPENROUTER_API_KEY: 'k', OPENROUTER_MODEL: 'm', FAL_API_KEY: 'f' };
    const names = (role: string) => listenerPlans(loadConfig({ ...studio, ARABFY_ROLE: role })).map((plan) => plan.name);
    expect(names('web')).toEqual(['app', 'storefront']);
    expect(names('worker')).toEqual(['relay', 'tools']);
    expect(names('all')).toEqual(['app', 'storefront', 'relay', 'tools']);
  });

  it('refuses a role the program does not know', () => {
    expect(() => loadConfig({ ARABFY_ROLE: 'edge' })).toThrow(/ARABFY_ROLE/);
  });

  it('delivers the outbox on `worker` and leaves it alone on `web`', async () => {
    const store = await insertStore(td, `role-${randomUUID().slice(0, 8)}`);
    const insert = (id: string) =>
      td.admin.query(
        "INSERT INTO outbox_events (store_id, id, type, entity_type, entity_id, entity_version, payload, created_at, next_attempt_at) VALUES ($1, $2, 'store.created', 'store', $1, 1, '{}', now(), now())",
        [store, id],
      );
    const background = { dispatchMs: 40, workerMs: SLOW, expireMs: SLOW, buildSuccessMs: SLOW, liveSweepMs: SLOW, retentionMs: SLOW, retentionFirstMs: SLOW };
    const boot = (role: string): Promise<Application> => startApplication(loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0', ARABFY_ROLE: role }), { background });
    const done = async (id: string): Promise<boolean> => (await td.admin.query('SELECT done_at FROM outbox_events WHERE id = $1', [id])).rows[0]?.done_at !== null;

    const webEvent = randomUUID();
    await insert(webEvent);
    const web = await boot('web');
    await sleep(600);
    const webDelivered = await done(webEvent);
    await web.stop();
    expect(webDelivered).toBe(false);

    const worker = await boot('worker');
    try {
      await expect.poll(() => done(webEvent), { timeout: 10_000 }).toBe(true);
    } finally {
      await worker.stop();
    }
  }, 60_000);
});
