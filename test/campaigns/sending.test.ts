// CMP-2, CMP-3, CMP-4 (spec 18.15): never two mails under retries and two workers, pause and resume, and the pace.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCampaigns, type CampaignsKit, type Shop } from './kit.ts';

let kit: CampaignsKit;
const MINUTE = 60_000;

beforeAll(async () => {
  kit = await startCampaigns();
});
afterAll(async () => {
  await kit.close();
});

async function ready(count: number): Promise<{ readonly shop: Shop; readonly id: string }> {
  const shop = await kit.pages.shop();
  await kit.people(shop, Array.from({ length: count }, () => ({})));
  const id = await kit.create(shop);
  await kit.m27b.campaigns.schedule(shop.owner, id, undefined);
  kit.mails.length = 0;
  kit.provider.status = 200;
  kit.provider.delayMs = 0;
  // Each case starts a day apart, so one case's sends never count against another's pace.
  kit.advance(24 * 60 * MINUTE);
  return { shop, id };
}

const distinct = (): number => new Set(kit.mails.map((m) => m.to)).size;

describe('CMP-2: never twice', () => {
  it('sends each person one mail when two workers run at once', async () => {
    const { id } = await ready(30);
    kit.provider.delayMs = 5;
    await Promise.all([kit.runJob(), kit.runJob(), kit.runJob()]);
    expect(kit.mails).toHaveLength(30);
    expect(distinct()).toBe(30);
    expect(await kit.statuses(id)).toEqual({ sent: 30 });
  });

  it('tries again later what the provider did not take, and then sends it once', async () => {
    const { id } = await ready(3);
    kit.provider.status = 503;
    await kit.runJob();
    expect(await kit.statuses(id)).toEqual({ queued: 3 });
    kit.provider.status = 200;
    await kit.runJob();
    expect(kit.mails).toEqual([]);
    kit.advance(2 * MINUTE);
    await kit.runJob();
    await kit.runJob();
    expect(kit.mails).toHaveLength(3);
    expect(await kit.statuses(id)).toEqual({ sent: 3 });
  });

  it('fails for good a mail the provider refuses, and one whose fate is not known', async () => {
    const { id } = await ready(2);
    kit.provider.status = 400;
    await kit.runJob();
    expect(await kit.statuses(id)).toEqual({ failed: 2 });
    // A worker that died between sending and writing leaves the row «sending»: it is failed, never sent again.
    const stuck = await ready(1);
    await kit.query("UPDATE campaign_recipients SET status = 'sending', claimed_at = $2 WHERE campaign_id = $1", [stuck.id, kit.pages.rig.clock.now()]);
    await kit.query("UPDATE campaigns SET status = 'sending', started_at = now() WHERE id = $1", [stuck.id]);
    await kit.query(
      `INSERT INTO campaign_recipients (store_id, id, campaign_id, customer_id, email, language, token, status, claimed_at, next_at)
       SELECT store_id, gen_random_uuid(), $1, id, email, 'ar', 'stuck-token-stuck-token-stuck-to', 'sending', $2, $2 FROM customers WHERE store_id = $3`,
      [stuck.id, kit.pages.rig.clock.now(), stuck.shop.storeId],
    );
    kit.advance(11 * MINUTE);
    await kit.runJob();
    expect(kit.mails).toEqual([]);
    expect(await kit.statuses(stuck.id)).toEqual({ failed: 1 });
    expect((await kit.query('SELECT reason FROM campaign_recipients WHERE campaign_id = $1', [stuck.id]))[0]).toEqual({ reason: 'outcome_unknown' });
  });
});

describe('CMP-3: pause and resume', () => {
  it('sends nothing while paused and the rest once resumed, without repeating', async () => {
    const { shop, id } = await ready(130);
    await kit.runJob();
    expect(kit.mails).toHaveLength(100);
    await kit.m27b.campaigns.pause(shop.owner, id);
    kit.advance(2 * MINUTE);
    await kit.runJob();
    expect(kit.mails).toHaveLength(100);
    await kit.m27b.campaigns.resume(shop.owner, id);
    await kit.runJob();
    expect(kit.mails).toHaveLength(130);
    expect(distinct()).toBe(130);
    expect((await kit.m27b.campaigns.get(shop.owner, id)).campaign.status).toBe('finished');
  });

  it('paused before it started, starts when resumed', async () => {
    const { shop, id } = await ready(2);
    await kit.m27b.campaigns.pause(shop.owner, id);
    await kit.runJob();
    expect(kit.mails).toEqual([]);
    await kit.m27b.campaigns.resume(shop.owner, id);
    await kit.runJob();
    expect(kit.mails).toHaveLength(2);
  });
});

describe('CMP-4: the pace', () => {
  it('sends at most 100 a minute and, on the starter plan, 500 a day, and the rest the next day', async () => {
    const { id } = await ready(520);
    const at = kit.pages.rig.clock.now();
    // Early in the UTC day, so the minutes below do not cross midnight.
    kit.advance(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1, 1) - at.getTime());
    await kit.runJob();
    expect(kit.mails).toHaveLength(100);
    await kit.runJob();
    expect(kit.mails).toHaveLength(100);
    for (let minute = 0; minute < 6; minute += 1) {
      kit.advance(MINUTE + 1000);
      await kit.runJob();
    }
    expect(kit.mails).toHaveLength(500);
    expect(await kit.statuses(id)).toEqual({ sent: 500, queued: 20 });
    kit.advance(24 * 60 * MINUTE);
    await kit.runJob();
    expect(kit.mails).toHaveLength(520);
    expect(distinct()).toBe(520);
  });
});
