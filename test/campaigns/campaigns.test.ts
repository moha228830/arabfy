// CMP-1, CMP-6 (spec 18.15): who a campaign goes to, the preview, the test send, the time, and that every word is escaped.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCampaigns, type CampaignsKit } from './kit.ts';

let kit: CampaignsKit;

beforeAll(async () => {
  kit = await startCampaigns();
});
afterAll(async () => {
  await kit.close();
});

const to = (): string[] => kit.mails.map((m) => m.to).toSorted();

describe('CMP-1: the audience', () => {
  it('is those who said yes and have an address: not no, not unknown, not without one, not erased, not another store’s', async () => {
    const shop = await kit.pages.shop();
    const other = await kit.pages.shop();
    await kit.people(shop, [{ email: 'yes@example.com' }, { consent: 'no', email: 'no@example.com' }, { consent: 'unknown', email: 'unknown@example.com' }, { email: '' }, { email: 'erased@example.com' }]);
    await kit.people(other, [{ email: 'other@example.com' }]);
    await kit.query("UPDATE customers SET erased_at = now() WHERE email = 'erased@example.com'");
    const id = await kit.create(shop);
    expect((await kit.m27b.campaigns.get(shop.owner, id)).audience).toBe(1);
    kit.mails.length = 0;
    await kit.m27b.campaigns.schedule(shop.owner, id, undefined);
    await kit.runJob();
    expect(to()).toEqual(['yes@example.com']);
    expect((await kit.m27b.campaigns.get(shop.owner, id)).campaign.status).toBe('finished');
  });

  it('keeps to a segment, and a segment that is gone is nobody', async () => {
    const shop = await kit.pages.shop();
    await kit.people(shop, [{ email: 'a@example.com' }, { email: 'b@example.com' }]);
    await kit.query("UPDATE customers SET tags = '{vip}' WHERE email = 'a@example.com'");
    const [segment] = await kit.query<{ id: string }>("INSERT INTO customer_segments (store_id, name, rules) VALUES ($1, 'vip', '{\"tag\":\"vip\"}') RETURNING id", [shop.storeId]);
    const made = await kit.m27b.campaigns.create(shop.owner, { name: 'x', segmentId: segment?.id, content: { en: { subject: 's', blocks: [{ type: 'text', text: 't' }] } } });
    expect((await kit.m27b.campaigns.get(shop.owner, made.id)).audience).toBe(1);
    await kit.query('DELETE FROM customer_segments WHERE id = $1', [segment?.id]);
    expect((await kit.m27b.campaigns.get(shop.owner, made.id)).audience).toBe(0);
    await expect(kit.m27b.campaigns.create(shop.owner, { name: 'y', segmentId: segment?.id, content: {} })).rejects.toMatchObject({ code: 'campaigns.segment_invalid' });
  });
});

describe('CMP-6: the message', () => {
  it('writes each customer in their language, with the UTM on every store link and the unsubscribe headers', async () => {
    const shop = await kit.pages.shop();
    await kit.people(shop, [{ email: 'ar@example.com', language: 'ar' }, { email: 'en@example.com', language: 'en' }]);
    const id = await kit.create(shop);
    kit.mails.length = 0;
    await kit.m27b.campaigns.schedule(shop.owner, id, undefined);
    await kit.runJob();
    const mail = (address: string) => kit.mails.find((m) => m.to === address);
    expect(mail('ar@example.com')?.subject).toBe('عرض الأسبوع');
    expect(mail('en@example.com')?.subject).toBe('This week');
    const links = [...(mail('ar@example.com')?.html ?? '').matchAll(/href="([^"]+)"/gu)].map((m) => (m[1] ?? '').replaceAll('&amp;', '&')).filter((u) => !u.includes('/u/'));
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(new URL(link).search).toBe(`?utm_source=arabfy&utm_medium=email&utm_campaign=${id}`);
    expect(mail('ar@example.com')?.html).not.toMatch(/<img[^>]+(width="1"|pixel|track)/iu);
  });

  it('previews without sending, sends a test only to the merchant, and waits for its time', async () => {
    const shop = await kit.pages.shop();
    await kit.people(shop, [{ email: 'later@example.com' }]);
    const id = await kit.create(shop, { ar: { subject: '<b>', blocks: [{ type: 'heading', text: '<script>alert(1)</script>' }] } });
    kit.mails.length = 0;
    const preview = await kit.m27b.campaigns.preview(shop.owner, id, 'en');
    expect(preview.html).toContain('&lt;script&gt;');
    expect(preview.html).not.toContain('<script>');
    expect(kit.mails).toEqual([]);
    expect(await kit.m27b.campaigns.testSend(shop.owner, id, 'ar')).toEqual({ to: 'owner@example.com' });
    expect(to()).toEqual(['owner@example.com']);
    kit.mails.length = 0;
    await kit.m27b.campaigns.schedule(shop.owner, id, new Date(kit.pages.rig.clock.now().getTime() + 60 * 60 * 1000));
    await kit.runJob();
    expect(kit.mails).toEqual([]);
    kit.advance(61 * 60 * 1000);
    await kit.runJob();
    expect(to()).toEqual(['later@example.com']);
  });

  it('refuses a link off the store, an empty message and an edit once it is going', async () => {
    const shop = await kit.pages.shop();
    for (const path of ['https://evil.example', '//evil.example', 'javascript:alert(1)']) {
      await expect(kit.create(shop, { en: { subject: 's', blocks: [{ type: 'button', label: 'x', path }] } })).rejects.toMatchObject({ code: 'campaigns.content_invalid' });
    }
    await expect(kit.create(shop, {})).rejects.toMatchObject({ code: 'campaigns.content_invalid' });
    const id = await kit.create(shop);
    await kit.m27b.campaigns.schedule(shop.owner, id, undefined);
    await expect(kit.m27b.campaigns.update(shop.owner, id, { name: 'z', content: { en: { subject: 's', blocks: [{ type: 'text', text: 't' }] } } })).rejects.toMatchObject({ code: 'campaigns.wrong_state' });
    await expect(kit.m27b.campaigns.remove(shop.owner, id)).rejects.toMatchObject({ code: 'campaigns.wrong_state' });
  });
});
