// Visits on a real database (spec 18.11): the session window, the day's salt, the bots, the roll-up and the report, and
// that one store never reads another's numbers.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresTrafficMaintenance } from '../../src/modules/traffic/infra/postgres-traffic.ts';
import { DAY, HOUR, MINUTE, startRig, type TrafficRig } from './kit.ts';

let rig: TrafficRig;
beforeAll(async () => {
  rig = await startRig();
});
afterAll(async () => {
  await rig.close();
});

const sessionsOf = (storeId: string): Promise<{ session_id: string }[]> => rig.rows('SELECT DISTINCT session_id FROM traffic_hits WHERE store_id = $1', [storeId]);

describe('the visitor and the session (TRF-1, TRF-8)', () => {
  it('keeps one session until 30 minutes pass without a hit, then starts another', async () => {
    const store = await rig.store('window-shop');
    await rig.view(store, '203.0.113.1');
    rig.clock.advance(29 * MINUTE);
    await rig.view(store, '203.0.113.1');
    expect(await sessionsOf(store)).toHaveLength(1);
    rig.clock.advance(31 * MINUTE);
    await rig.view(store, '203.0.113.1');
    expect(await sessionsOf(store)).toHaveLength(2);
    await rig.view(store, '203.0.113.2');
    expect(await sessionsOf(store)).toHaveLength(3);
  });

  it('gives the same visitor another id on another day and deletes the salt of the day that passed', async () => {
    const store = await rig.store('salt-shop');
    await rig.view(store, '203.0.113.1');
    const before = await rig.rows<{ day: string }>('SELECT day::text AS day FROM traffic_salts');
    const [first] = await rig.rows<{ visitor: Buffer }>('SELECT visitor FROM traffic_live WHERE store_id = $1', [store]);
    rig.clock.advance(DAY);
    await rig.roll();
    await rig.view(store, '203.0.113.1');
    const all = await rig.rows<{ visitor: Buffer }>('SELECT visitor FROM traffic_live WHERE store_id = $1', [store]);
    expect(all.map((r) => r.visitor.toString('hex'))).not.toEqual([first?.visitor.toString('hex')]);
    const days = await rig.rows<{ day: string }>('SELECT day::text AS day FROM traffic_salts ORDER BY day');
    for (const old of before) expect(days.map((d) => d.day)).not.toContain(old.day);
    expect(days.map((d) => d.day)).toEqual([rig.clock.now().toISOString().slice(0, 10)]);
  });

  it('does not count a bot (TRF-2)', async () => {
    const store = await rig.store('bot-shop');
    await rig.view(store, '203.0.113.1', { p: 'home' }, 'Mozilla/5.0 (compatible; Googlebot/2.1)');
    await rig.view(store, '203.0.113.1', { p: 'home' }, '');
    await rig.recorder.cartAdd({ storeId: store, ip: '203.0.113.1', userAgent: 'curl/8.0', host: 'x', cartTokenHash: 'x' });
    expect(await sessionsOf(store)).toHaveLength(0);
    expect(await rig.rows('SELECT 1 FROM traffic_live WHERE store_id = $1', [store])).toHaveLength(0);
  });
});

describe('the roll-up (TRF-12, TRF-19)', () => {
  it('counts sessions, visitors, the funnel and the sources, and running it again changes nothing', async () => {
    const store = await rig.store('funnel-shop');
    const product = '33333333-3333-4333-8333-333333333333';
    await rig.view(store, '198.51.100.1', { p: 'home', r: 'google.com' });
    await rig.view(store, '198.51.100.1', { p: 'product', i: product });
    await rig.view(store, '198.51.100.2', { p: 'home', m: 'cpc', s: 'meta', c: 'Spring' });
    rig.clock.advance(2 * MINUTE);
    await rig.roll();
    const totals = (): Promise<{ sessions: number; visitors: number; viewed: number; key: string; dim: string }[]> =>
      rig.rows('SELECT dim, key, sessions, visitors, viewed FROM traffic_hourly WHERE store_id = $1 ORDER BY dim, key', [store]);
    const first = await totals();
    expect(first.filter((r) => r.dim === 'total')).toEqual([{ dim: 'total', key: '', sessions: 2, visitors: 2, viewed: 1 }]);
    expect(first.filter((r) => r.dim === 'source').map((r) => [r.key, r.sessions])).toEqual([['paid', 1], ['search', 1]]);
    expect(first.filter((r) => r.dim === 'campaign').map((r) => r.key)).toEqual(['Spring\tmeta\tcpc']);
    // The same hits read a second time, as after a crash before the watermark was saved.
    await rig.td.admin.query("UPDATE traffic_rollup_state SET upto = '-infinity'");
    await rig.roll();
    expect(await totals()).toEqual(first);

    const report = await rig.reports.read(rig.owner(store), {});
    expect(report.totals).toEqual({ sessions: 2, visitors: 2, viewedProduct: 1, addedToCart: 0, reachedCheckout: 0, ordered: 0, orders: 0 });
    expect(report.sources.map((s) => s.source).toSorted()).toEqual(['paid', 'search']);
    expect(report.campaigns[0]).toMatchObject({ campaign: 'Spring', utmSource: 'meta', utmMedium: 'cpc', sessions: 1 });
    expect(report.landingPages[0]).toMatchObject({ page: 'home', sessions: 2 });
    expect(report.products).toEqual([{ productId: product, titleAr: '', titleEn: '', viewed: 1, addedToCart: 0 }]);
    expect(report.devices).toEqual([expect.objectContaining({ device: 'desktop', sessions: 2 })]);
  });

  it('buckets by the store time zone: a session late in the UTC day is the next day in Riyadh', async () => {
    const store = await rig.store('zone-shop');
    rig.clock.set(new Date('2030-06-01T22:30:00Z'));
    await rig.view(store, '198.51.100.7');
    rig.clock.advance(2 * MINUTE);
    await rig.roll();
    const report = await rig.reports.read(rig.owner(store), { from: '2030-06-01', to: '2030-06-02' });
    expect(report.series).toEqual([{ date: '2030-06-02', sessions: 1, visitors: 1, orders: 0 }]);
    const week = await rig.reports.read(rig.owner(store), { from: '2030-06-01', to: '2030-06-02', grain: 'month' });
    expect(week.series).toEqual([{ date: '2030-06-01', sessions: 1, visitors: 1, orders: 0 }]);
  });

  it('catches up after a stop, one window after another, and empties a day older than three only once it is read', async () => {
    const store = await rig.store('catch-shop');
    rig.clock.set(new Date('2030-07-01T01:00:00Z'));
    const maintenance = createPostgresTrafficMaintenance(rig.td.db);
    await rig.view(store, '198.51.100.8');
    rig.clock.advance(3 * HOUR);
    await rig.view(store, '198.51.100.9');
    const kept = async (): Promise<number> => (await rig.rows<{ n: number }>('SELECT count(*)::int AS n FROM traffic_hits WHERE store_id = $1', [store]))[0]?.n ?? 0;
    rig.clock.advance(5 * DAY);
    // Not yet read: the old day stays.
    await maintenance.maintain(rig.clock.now());
    expect(await kept()).toBe(2);
    await rig.roll();
    expect(await rig.rows<{ sessions: number }>("SELECT sum(sessions)::int AS sessions FROM traffic_hourly WHERE store_id = $1 AND dim = 'total'", [store])).toEqual([{ sessions: 2 }]);
    await maintenance.maintain(rig.clock.now());
    expect(await kept()).toBe(0);
  });
});

describe('one store never reads another (TRF-13)', () => {
  it('answers each store with its own numbers only, and the raw hits read nothing without the store', async () => {
    const mine = await rig.store('mine-shop');
    const theirs = await rig.store('their-shop');
    rig.clock.set(new Date('2030-08-01T12:00:00Z'));
    await rig.view(theirs, '198.51.100.10');
    rig.clock.advance(2 * MINUTE);
    await rig.roll();
    expect((await rig.reports.read(rig.owner(mine), {})).totals.sessions).toBe(0);
    expect((await rig.reports.read(rig.owner(theirs), {})).totals.sessions).toBe(1);
    await expect(rig.reports.read({ ...rig.owner(mine), storeId: mine, scopes: new Set() }, {})).rejects.toMatchObject({ kind: 'forbidden' });
    const seen = await rig.td.db.withStore(mine, async (tx) => {
      const { sql } = await import('kysely');
      return (await sql<{ n: string }>`SELECT count(*)::text AS n FROM traffic_hourly`.execute(tx)).rows[0]?.n;
    });
    expect(seen).toBe('0');
    const client = rig.td.rawPool('arabfy_app');
    expect((await client.query('SELECT * FROM traffic_hits')).rows).toEqual([]);
    const raw = await rig.td.db.withStore(mine, async (tx) => {
      const { sql } = await import('kysely');
      return (await sql<{ n: string }>`SELECT count(*)::text AS n FROM traffic_hits`.execute(tx)).rows[0]?.n;
    });
    expect(raw).toBe('0');
  });
});
