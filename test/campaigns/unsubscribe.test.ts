// CNS-2 (spec 18.15): every campaign mail unsubscribes with one click (the two headers, RFC 8058), once or many times.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECKOUT_ORIGIN } from '../reviews/kit.ts';
import { startCampaigns, type CampaignsKit, type Shop } from './kit.ts';

let kit: CampaignsKit;
let shop: Shop;

beforeAll(async () => {
  kit = await startCampaigns();
  shop = await kit.pages.shop();
});
afterAll(async () => {
  await kit.close();
});

const consent = async (): Promise<{ marketing_consent: string; marketing_consent_source: string; at: string } | undefined> =>
  (await kit.query<{ marketing_consent: string; marketing_consent_source: string; at: string }>('SELECT marketing_consent, marketing_consent_source, marketing_consent_at::text AS at FROM customers WHERE store_id = $1', [shop.storeId]))[0];

describe('CNS-2: unsubscribe', () => {
  it('names the link in both headers, and one post says no, from unsubscribe, once', async () => {
    await kit.people(shop, [{ email: 'leaver@example.com' }]);
    const id = await kit.create(shop);
    await kit.m27b.campaigns.schedule(shop.owner, id, undefined);
    await kit.runJob();
    const headers = kit.mails[0]?.headers ?? {};
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const url = /^<(.+)>$/u.exec(headers['List-Unsubscribe'] ?? '')?.[1] ?? '';
    expect(url.startsWith(`${CHECKOUT_ORIGIN}/u/${shop.subdomain}/`)).toBe(true);
    expect(kit.mails[0]?.html).toContain(url);
    expect(kit.mails[0]?.text).toContain(url);
    const path = url.slice(CHECKOUT_ORIGIN.length);

    // Opening the link changes nothing: a mail scanner that follows it unsubscribes nobody.
    expect((await kit.get(path)).statusCode).toBe(200);
    expect((await consent())?.marketing_consent).toBe('yes');

    const one = await kit.postRaw(path, 'List-Unsubscribe=One-Click');
    expect(one.statusCode).toBe(200);
    const after = await consent();
    expect(after).toMatchObject({ marketing_consent: 'no', marketing_consent_source: 'unsubscribe' });
    expect(await kit.statuses(id)).toEqual({ unsubscribed: 1 });
    kit.advance(60_000);
    expect((await kit.postRaw(path, 'List-Unsubscribe=One-Click')).statusCode).toBe(200);
    expect(await consent()).toEqual(after);
    expect((await kit.m27b.campaigns.get(shop.owner, id)).results).toMatchObject({ sent: 1, unsubscribed: 1 });
  });

  it('answers 404 to a token nobody has, and to another store’s', async () => {
    const [row] = await kit.query<{ token: string }>('SELECT token FROM campaign_recipients WHERE store_id = $1', [shop.storeId]);
    const other = await kit.pages.shop();
    expect((await kit.postRaw(`/u/${other.subdomain}/${row?.token ?? ''}`, '')).statusCode).toBe(404);
    expect((await kit.postRaw(`/u/${shop.subdomain}/${'A'.repeat(32)}`, '')).statusCode).toBe(404);
  });

  it('writes to nobody who unsubscribed while the campaign was waiting', async () => {
    const quiet = await kit.pages.shop();
    await kit.people(quiet, [{ email: 'stays@example.com' }, { email: 'goes@example.com' }]);
    const id = await kit.create(quiet);
    await kit.m27b.campaigns.schedule(quiet.owner, id, undefined);
    kit.provider.status = 503;
    await kit.runJob();
    kit.provider.status = 200;
    await kit.query("UPDATE customers SET marketing_consent = 'no', marketing_consent_source = 'merchant' WHERE email = 'goes@example.com'");
    kit.mails.length = 0;
    kit.advance(5 * 60_000);
    await kit.runJob();
    expect(kit.mails.map((m) => m.to)).toEqual(['stays@example.com']);
  });
});
