// Loyalty waits for the shoppers' sign-in (m28, spec 18.14): until then a store cannot switch it on, so no points pile up
// that nobody can spend and no cart promises them. A store that had it on keeps it, and its points stay honoured.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemClock } from '../../src/kernel/clock.ts';
import { createLoyaltyService } from '../../src/modules/loyalty/index.ts';
import { createPostgresLoyalty } from '../../src/modules/loyalty/infra/postgres-loyalty.ts';
import { boot, type Rig } from '../marketing/kit.ts';

let rig: Rig;
const ON = { enabled: true, earnRate: '1', pointValueMinor: '10', minRedeemPoints: '0', maxSharePercent: 50, expiryMonths: null, welcomePoints: '0', returnWindowDays: 0 };

beforeAll(async () => {
  rig = await boot();
});
afterAll(async () => {
  await rig.stop();
});

describe('loyalty before the shoppers sign in', () => {
  it('refuses to switch the programme on, and saves it off', async () => {
    const held = createLoyaltyService({ repository: createPostgresLoyalty(rig.p.td.db), clock: systemClock });
    await expect(held.saveSettings(rig.owner, ON)).rejects.toMatchObject({ code: 'loyalty.not_yet' });
    expect((await held.settings(rig.owner)).enabled).toBe(false);
    expect((await held.saveSettings(rig.owner, { ...ON, enabled: false, earnRate: '2' })).earnRate).toBe('2');
    expect(await held.earnedFor(rig.shop.storeId, 10_000n, 'SAR')).toBe(0);
  });

  it('leaves a store that already had it on as it was', async () => {
    await rig.m.loyalty.saveSettings(rig.owner, ON);
    const held = createLoyaltyService({ repository: createPostgresLoyalty(rig.p.td.db), clock: systemClock });
    expect((await held.saveSettings(rig.owner, { ...ON, minRedeemPoints: '5' })).enabled).toBe(true);
  });

  it('is how the program composes it', () => {
    expect(readFileSync(new URL('../../src/main.ts', import.meta.url), 'utf8')).not.toMatch(/loyaltyOpen/u);
  });
});
