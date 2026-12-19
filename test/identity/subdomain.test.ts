// IDN-1: a subdomain that is used, reserved, malformed, holds `--`, or belongs
// to a store deleted less than 90 days ago is refused, and nothing is created.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import { RESERVED_SUBDOMAINS } from '../../src/kernel/http/subdomain.ts';
import { SUBDOMAIN_RESERVED_DAYS } from '../../src/modules/stores/domain/lifecycle.ts';
import { account, countRows, createRig, DAY, makeActiveStore, makeStore, mustActor, ownerActor, START, type Rig } from '../stores/kit.ts';

let rig: Rig;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

async function codeOf(run: Promise<unknown>): Promise<{ kind: string; code: string } | undefined> {
  try {
    await run;
    return undefined;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { kind: error.kind, code: error.code };
  }
}

async function counts(): Promise<[number, number, number]> {
  return [await countRows(rig, 'stores'), await countRows(rig, 'store_members'), await countRows(rig, 'locations')];
}

describe('IDN-1: a subdomain that is refused creates nothing', () => {
  it('a name already in use', async () => {
    await makeStore(rig, account(), { subdomain: 'taken-name' });
    const before = await counts();
    const refused = await codeOf(rig.service.createStore(account(), { name: 'Other', subdomain: 'taken-name', currency: 'SAR' }));
    expect(refused).toEqual({ kind: 'conflict', code: 'store.subdomain_taken' });
    expect(await counts()).toEqual(before);
  });

  it('every reserved name', async () => {
    const before = await counts();
    for (const name of RESERVED_SUBDOMAINS.filter((n) => n.length >= 3)) {
      const refused = await codeOf(rig.service.createStore(account(), { name: 'Shop', subdomain: name, currency: 'SAR' }));
      expect([name, refused]).toEqual([name, { kind: 'invalid', code: 'store.subdomain_reserved' }]);
    }
    expect(await counts()).toEqual(before);
  });

  it.each([
    ['too short', 'ab', 'store.subdomain_length'],
    ['too long', 'a'.repeat(41), 'store.subdomain_length'],
    ['capital letters', 'Shop-One', 'store.subdomain_characters'],
    ['an underscore', 'shop_one', 'store.subdomain_characters'],
    ['Arabic letters', 'متجر-الورد', 'store.subdomain_characters'],
    ['a leading hyphen', '-shop', 'store.subdomain_edge_hyphen'],
    ['a trailing hyphen', 'shop-', 'store.subdomain_edge_hyphen'],
    ['two hyphens in a row', 'my--shop', 'store.subdomain_double_hyphen'],
    ['a dot', 'my.shop', 'store.subdomain_characters'],
  ])('%s', async (_label, name, code) => {
    const before = await counts();
    const refused = await codeOf(rig.service.createStore(account(), { name: 'Shop', subdomain: name, currency: 'SAR' }));
    expect(refused).toEqual({ kind: 'invalid', code });
    expect(await counts()).toEqual(before);
  });

  it('the name of a store deleted less than 90 days ago, and free again on the 90th day', async () => {
    const { owner, store } = await makeActiveStore(rig, account(), { subdomain: 'old-shop' });
    const actor = ownerActor(owner, store.id);
    rig.clock.set(START);
    await rig.service.closeStore(actor);
    rig.clock.advance(30 * DAY);
    expect(await rig.service.deleteClosedStores(rig.clock.now())).toEqual([store.id]);
    const deletedAt = rig.clock.now();

    const before = await counts();
    for (const days of [0, 1, SUBDOMAIN_RESERVED_DAYS - 1]) {
      rig.clock.set(new Date(deletedAt.getTime() + days * DAY));
      const refused = await codeOf(rig.service.createStore(account(), { name: 'Reborn', subdomain: 'old-shop', currency: 'SAR' }));
      expect([days, refused]).toEqual([days, { kind: 'conflict', code: 'store.subdomain_held' }]);
    }
    // One millisecond before the 90th day: still held.
    rig.clock.set(new Date(deletedAt.getTime() + SUBDOMAIN_RESERVED_DAYS * DAY - 1));
    expect(await codeOf(rig.service.createStore(account(), { name: 'Reborn', subdomain: 'old-shop', currency: 'SAR' }))).toEqual({
      kind: 'conflict',
      code: 'store.subdomain_held',
    });
    expect(await counts()).toEqual(before);

    rig.clock.set(new Date(deletedAt.getTime() + SUBDOMAIN_RESERVED_DAYS * DAY));
    const reborn = await rig.service.createStore(account(), { name: 'Reborn', subdomain: 'old-shop', currency: 'SAR' });
    expect(reborn.subdomain).toBe('old-shop');
    // The host now means the new store, not the deleted one.
    expect(await rig.td.db.resolveStore('old-shop.example.test')).toEqual({ id: reborn.id, status: 'pending_review' });
  });

  it('two creations of the same name at once: one wins, one is refused, one store exists', async () => {
    const results = await Promise.all(
      [account(), account(), account()].map((owner) =>
        codeOf(rig.service.createStore(owner, { name: 'Race', subdomain: 'race-name', currency: 'SAR' })),
      ),
    );
    expect(results.filter((r) => r === undefined)).toHaveLength(1);
    expect(results.filter((r) => r?.code === 'store.subdomain_taken')).toHaveLength(2);
    const rows = await rig.td.admin.query(`SELECT 1 FROM stores WHERE subdomain = 'race-name'`);
    expect(rows.rowCount).toBe(1);
  });
});

describe('IDN-1: changing the subdomain follows the same rules', () => {
  it('refuses a used, a reserved, a malformed and a held name, and keeps the old one', async () => {
    await makeStore(rig, account(), { subdomain: 'change-taken' });
    const { owner, store } = await makeStore(rig, account(), { subdomain: 'change-mine' });
    const actor = await mustActor(rig, owner, store.id);
    expect(await codeOf(rig.service.changeSubdomain(actor, { subdomain: 'change-taken' }))).toEqual({ kind: 'conflict', code: 'store.subdomain_taken' });
    expect(await codeOf(rig.service.changeSubdomain(actor, { subdomain: 'admin' }))).toEqual({ kind: 'invalid', code: 'store.subdomain_reserved' });
    expect(await codeOf(rig.service.changeSubdomain(actor, { subdomain: 'a--b' }))).toEqual({ kind: 'invalid', code: 'store.subdomain_double_hyphen' });
    const kept = await rig.service.listMyStores(owner);
    expect(kept[0]?.subdomain).toBe('change-mine');
  });

  it('refuses the name of a store deleted less than 90 days ago', async () => {
    const gone = await makeActiveStore(rig, account(), { subdomain: 'gone-soon' });
    rig.clock.set(START);
    await rig.service.closeStore(ownerActor(gone.owner, gone.store.id));
    rig.clock.advance(30 * DAY);
    await rig.service.deleteClosedStores(rig.clock.now());
    const { owner, store } = await makeStore(rig, account(), { subdomain: 'wants-gone' });
    const actor = await mustActor(rig, owner, store.id);
    expect(await codeOf(rig.service.changeSubdomain(actor, { subdomain: 'gone-soon' }))).toEqual({ kind: 'conflict', code: 'store.subdomain_held' });
    rig.clock.advance(SUBDOMAIN_RESERVED_DAYS * DAY);
    const moved = await rig.service.changeSubdomain(actor, { subdomain: 'gone-soon' });
    expect(moved.subdomain).toBe('gone-soon');
  });

  it('changing to the current name changes nothing', async () => {
    const { owner, store } = await makeStore(rig, account(), { subdomain: 'same-name' });
    const moved = await rig.service.changeSubdomain(await mustActor(rig, owner, store.id), { subdomain: 'same-name' });
    expect(moved.subdomain).toBe('same-name');
  });
});

describe('a subdomain made from the store name', () => {
  it('transliterates a Latin name', async () => {
    const made = await rig.service.createStore(account(), { name: '  Sunrise Coffee & Co.  ', currency: 'SAR' });
    expect(made.subdomain).toBe('sunrise-coffee-co');
  });

  it('makes a valid, readable name from an Arabic one', async () => {
    const made = await rig.service.createStore(account(), { name: 'متجر الورد', currency: 'SAR' });
    expect(made.subdomain).toMatch(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/);
    expect(made.subdomain).not.toContain('--');
  });

  it('falls back to a random suffix when the name makes nothing usable', async () => {
    const made = await rig.service.createStore(account(), { name: '!!! ???', currency: 'SAR' });
    expect(made.subdomain).toMatch(/^shop-[a-z0-9]{5}$/);
  });

  it('never gives a reserved or a used name, and gives two stores of one name two subdomains', async () => {
    const reserved = await rig.service.createStore(account(), { name: 'Admin', currency: 'SAR' });
    expect(reserved.subdomain).not.toBe('admin');
    expect(reserved.subdomain.startsWith('admin-')).toBe(true);
    const first = await rig.service.createStore(account(), { name: 'Twin Shop', currency: 'SAR' });
    const second = await rig.service.createStore(account(), { name: 'Twin Shop', currency: 'SAR' });
    expect(first.subdomain).toBe('twin-shop');
    expect(second.subdomain).not.toBe(first.subdomain);
    expect(second.subdomain.startsWith('twin-shop-')).toBe(true);
  });

  it('keeps a long name inside 40 characters', async () => {
    const made = await rig.service.createStore(account(), { name: 'x'.repeat(80), currency: 'SAR' });
    expect(made.subdomain.length).toBeLessThanOrEqual(40);
  });
});
