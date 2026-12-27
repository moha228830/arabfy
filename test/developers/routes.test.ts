// KEY-11 and WHK-11 (spec 18.12): managing keys and webhooks is the owner's alone, and the delivery log.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createDevKit, MADE_ENDPOINT, type DevKit, type Shop } from './kit.ts';

let kit: DevKit;
let shop: Shop;
beforeAll(async () => {
  kit = await createDevKit();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

const paths = (base: string) =>
  [
    ['GET', `${base}/api-keys`],
    ['POST', `${base}/api-keys`],
    ['POST', `${base}/api-keys/11111111-1111-4111-8111-111111111111/revoke`],
    ['GET', `${base}/webhooks`],
    ['POST', `${base}/webhooks`],
    ['GET', `${base}/webhooks/11111111-1111-4111-8111-111111111111/deliveries`],
    ['DELETE', `${base}/webhooks/11111111-1111-4111-8111-111111111111`],
  ] as const;

describe('managing them', () => {
  it('is the owner’s alone, and another owner sees nothing', async () => {
    const invited = await kit.http.h.identity.register({ email: 'staff-m26@example.com', password: 'correct horse battery', ip: '10.4.4.4' });
    await kit.rows(
      "INSERT INTO store_members (store_id, account_id, role, staff_groups, created_at) VALUES ($1, $2, 'staff', ARRAY['catalog','orders','content','theme','settings'], now())",
      [shop.merchant.storeId, invited.accountId],
    );
    const other = await kit.shop();
    for (const [method, url] of paths(shop.base)) {
      expect((await kit.call({ method, url, token: invited.sessionToken, body: {} })).status, `staff ${method} ${url}`).toBe(403);
      expect((await kit.call({ method, url, token: other.merchant.owner.sessionToken, body: {} })).status, `other ${method} ${url}`).toBe(404);
      expect((await kit.call({ method, url, body: {} })).status, `nobody ${method} ${url}`).toBe(401);
    }
  });
});

describe('the delivery log', () => {
  it('shows status, attempts, code and time of the latest deliveries, and no body or header of the answer', async () => {
    const owner = shop.merchant.owner.sessionToken;
    const made = MADE_ENDPOINT.parse((await kit.call({ method: 'POST', url: `${shop.base}/webhooks`, token: owner, body: { url: 'https://hooks.example.com/log', topics: ['order.created'] } })).body);
    await kit.call({ method: 'POST', url: `${shop.base}/webhooks/${made.endpoint.id}/test`, token: owner });
    await kit.deliver();
    const log = await kit.call({ url: `${shop.base}/webhooks/${made.endpoint.id}/deliveries`, token: owner });
    expect(log.status).toBe(200);
    const [line] = z.object({ deliveries: z.array(z.record(z.string(), z.unknown())) }).parse(log.body).deliveries;
    expect(line).toMatchObject({ topic: 'webhook.test', status: 'succeeded', attempts: 1, responseStatus: 200, errorCode: null });
    expect(typeof line?.['durationMs']).toBe('number');
    expect(log.text).not.toContain('never-kept');
    const other = await kit.shop();
    const theirs = await kit.call({ url: `${other.base}/webhooks/${made.endpoint.id}/deliveries`, token: other.merchant.owner.sessionToken });
    expect(theirs.status).toBe(404);
  });
});
