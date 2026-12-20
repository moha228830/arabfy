// The per-store cap inside the storefront (spec 16): every page asked for is counted before anything is read,
// a page the page cache answered is given back, and a store over its cap is refused 503 with Retry-After
// for itself alone. (The flood across stores, over real HTTP and separate processes, is test/load/fairness.test.ts.)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { storeAdmission } from '../../src/compose/fair-use.ts';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { createSharedCounter } from '../../src/kernel/fair-use.ts';
import { seedProduct } from './db-seed.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

const CAP = 5;
const clock = createFixedClock(new Date('2030-01-01T00:00:10.000Z'));

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ pageCacheBytes: 4 * 1024 * 1024, admission: storeAdmission(createSharedCounter({ clock }), CAP) });
  for (const subdomain of ['busy-shop', 'quiet-shop']) {
    const store = await h.seedLiveStore(subdomain);
    for (let i = 1; i <= 20; i += 1) await seedProduct(h.td, store.id, { handle: `p${String(i)}`, variants: [{ price: 1000 }] });
  }
});

afterAll(async () => {
  await h.close();
});

describe('StoreAdmission in the storefront', () => {
  it('lets a store render up to its cap in a second, then answers 503 with Retry-After for that store alone', async () => {
    clock.advance(1000);
    const statuses: number[] = [];
    let refusal: Awaited<ReturnType<Harness['get']>> | undefined;
    for (let i = 1; i <= 12; i += 1) {
      const res = await h.get(storeHost('busy-shop'), `/products/p${String(i)}`);
      statuses.push(res.statusCode);
      if (res.statusCode === 503) refusal = res;
    }
    expect(statuses).toEqual([...Array<number>(CAP).fill(200), ...Array<number>(12 - CAP).fill(503)]);
    expect(Number(refusal?.headers['retry-after'])).toBeGreaterThan(0);
    expect(refusal?.headers['cache-control']).toBe('no-store');
    // The neighbour is not touched, and the next second is a new window for the store that was refused.
    expect((await h.get(storeHost('quiet-shop'), '/products/p1')).statusCode).toBe(200);
    clock.advance(1000);
    expect((await h.get(storeHost('busy-shop'), '/products/p1')).statusCode).toBe(200);
  });

  it('does not count a page the page cache answers: the same page asked for far past the cap is never refused', async () => {
    clock.advance(1000);
    const before = h.calls.renders;
    for (let i = 0; i < 40; i += 1) expect((await h.get(storeHost('quiet-shop'), '/products/p2')).statusCode, `request ${String(i)}`).toBe(200);
    expect(h.calls.renders - before, 'rendered once, answered from the cache after').toBe(1);
  });

  it('refuses before it reads anything: a store over its cap costs the renderer and the database nothing', async () => {
    clock.advance(1000);
    for (let i = 1; i <= CAP; i += 1) await h.get(storeHost('busy-shop'), `/products/p${String(i + 5)}`);
    const before = h.calls.renders;
    const res = await h.get(storeHost('busy-shop'), '/products/p19');
    expect(res.statusCode).toBe(503);
    expect(h.calls.renders).toBe(before);
  });
});
